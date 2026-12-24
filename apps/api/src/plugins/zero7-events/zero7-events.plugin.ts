import type { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import {
  AdministratorEvent,
  Allocation,
  EventBus,
  HistoryEntryEvent,
  Logger,
  LogoutEvent,
  Order,
  OrderLine,
  OrderModification,
  PluginCommonModule,
  ProcessContext,
  ProductVariant,
  ProductVariantEvent,
  RequestContext,
  RequestContextService,
  RoleChangeEvent,
  RoleEvent,
  StockLocation,
  TransactionalConnection,
  VendurePlugin,
} from '@vendure/core';
import { createEvent, streamFor, type Envelope } from '@zero7/contracts';
import { In, IsNull } from 'typeorm';
import {
  connectNats,
  consume,
  enqueue,
  ensureStreams,
  handleOnce,
  jetStreamPublisher,
  OutboxRelay,
  type Db,
} from '@zero7/messaging';
import { env } from '../../env';
import {
  cancelledEventFor,
  isPlacedTransition,
  modifiedEventFor,
  placedEventFor,
} from './order-events';
import { addPlaced, applyStockChanged, type LocationIds } from './stock-sync';

const loggerCtx = 'Zero7Events';

/**
 * Domain events of the commerce service (ADR-0008). Order history entries write an
 * event into the outbox inside the order's own transaction (blocking handler);
 * the worker relays the outbox to NATS JetStream.
 *
 * History entries, not OrderStateTransitionEvent: Vendure publishes that event before
 * the transition hooks run, so stock allocations do not exist yet. The state-transition
 * entry is written after them, the cancellation entry carries the cancelled quantities.
 */
@VendurePlugin({
  imports: [PluginCommonModule],
  compatibility: '^3.0.0',
})
export class Zero7EventsPlugin implements OnApplicationBootstrap, OnApplicationShutdown {
  private relay: OutboxRelay | undefined;
  private closeNats: (() => Promise<void>) | undefined;
  private stopConsumer: (() => Promise<void>) | undefined;
  private locations: LocationIds | undefined;

  constructor(
    private readonly eventBus: EventBus,
    private readonly connection: TransactionalConnection,
    private readonly processContext: ProcessContext,
    private readonly requestContexts: RequestContextService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Staff sign-outs and permission changes: the services drop cached sessions at once.
    const staffChanged =
      (reason: 'logout' | 'role' | 'administrator') => (e: { ctx: RequestContext }) =>
        enqueue(
          this.connection.getRepository(e.ctx, OrderLine).manager,
          createEvent('commerce.staff.changed', 'commerce', { reason }),
          env.DB_SCHEMA,
        );
    this.eventBus.registerBlockingEventHandler({
      event: LogoutEvent,
      id: 'zero7-staff-logout-outbox',
      handler: async (e) => {
        if (e.ctx.apiType === 'admin') await staffChanged('logout')(e);
      },
    });
    this.eventBus.registerBlockingEventHandler({
      event: RoleEvent,
      id: 'zero7-staff-role-outbox',
      handler: staffChanged('role'),
    });
    this.eventBus.registerBlockingEventHandler({
      event: RoleChangeEvent,
      id: 'zero7-staff-role-change-outbox',
      handler: staffChanged('role'),
    });
    this.eventBus.registerBlockingEventHandler({
      event: AdministratorEvent,
      id: 'zero7-staff-administrator-outbox',
      handler: staffChanged('administrator'),
    });

    this.eventBus.registerBlockingEventHandler({
      event: HistoryEntryEvent,
      id: 'zero7-order-placed-outbox',
      handler: async (e) => {
        const input = typeof e.input === 'object' ? e.input : undefined;
        const states = input?.data as { from?: string; to?: string } | undefined;
        if (
          e.historyType !== 'order' ||
          e.type !== 'created' ||
          input?.type !== 'ORDER_STATE_TRANSITION' ||
          !isPlacedTransition(states?.from ?? '', states?.to ?? '')
        ) {
          return;
        }
        const orderId = (e.entity as { order?: { id: string | number } }).order?.id;
        const order =
          orderId === undefined
            ? null
            : await this.connection
                .getRepository(e.ctx, Order)
                .findOne({ where: { id: orderId }, relations: { customer: true } });
        if (!order) {
          return;
        }
        const lines = await this.connection.getRepository(e.ctx, OrderLine).find({
          where: { order: { id: order.id } },
          relations: { productVariant: { translations: true } },
        });
        const allocations = await this.connection.getRepository(e.ctx, Allocation).find({
          where: { orderLine: { id: In(lines.map((l) => l.id)) } },
          relations: { orderLine: true },
        });
        const locationOf = await this.locationOf();
        const data = placedEventFor(states!.from!, states!.to!, {
          code: order.code,
          channelCode: e.ctx.channel.code,
          totalWithTax: order.totalWithTax,
          shippingWithTax: order.shippingWithTax,
          languageCode: e.ctx.languageCode,
          customer: order.customer,
          lines: lines.map((l) => ({
            quantity: l.quantity,
            // Including order-level discounts, so the lines add up to the order total.
            unitPriceWithTax: l.proratedUnitPriceWithTax,
            lineTotalWithTax: l.proratedLinePriceWithTax,
            productVariantId: l.productVariantId,
            sku: l.productVariant.sku,
            locations: allocations.flatMap((a) => {
              const location = locationOf(a.stockLocationId);
              return String(a.orderLine.id) === String(l.id) && location
                ? [{ location, quantity: a.quantity }]
                : [];
            }),
            // Translations are not resolved on raw entities: pick the order language.
            name:
              (
                l.productVariant.translations.find((t) => t.languageCode === e.ctx.languageCode) ??
                l.productVariant.translations[0]
              )?.name ?? l.productVariant.sku,
          })),
        });
        if (data) {
          const manager = this.connection.getRepository(e.ctx, OrderLine).manager;
          await enqueue(
            manager,
            createEvent('commerce.order.placed', 'commerce', data),
            env.DB_SCHEMA,
          );
          // Inventory books online orders only (the till books its own receipts).
          if (data.channel !== 'pos') await addPlaced(manager, data.lines, env.DB_SCHEMA);
        }
      },
    });

    // Cancellations: the history entry carries the quantities actually cancelled per
    // line (full and partial); the order lines are already reduced at this point.
    this.eventBus.registerBlockingEventHandler({
      event: HistoryEntryEvent,
      id: 'zero7-order-cancelled-outbox',
      handler: async (e) => {
        const input = typeof e.input === 'object' ? e.input : undefined;
        if (
          e.historyType !== 'order' ||
          e.type !== 'created' ||
          input?.type !== 'ORDER_CANCELLATION'
        ) {
          return;
        }
        const cancelled = (
          input.data as { lines?: { orderLineId: string | number; quantity: number }[] }
        ).lines;
        if (!cancelled?.length) {
          return;
        }
        const repo = this.connection.getRepository(e.ctx, OrderLine);
        const lines = await repo.find({
          where: { id: In(cancelled.map((c) => c.orderLineId)) },
          relations: { order: true, productVariant: true },
        });
        const order = lines[0]?.order;
        // Only placed orders reached inventory; cancelling a draft or an unpaid order
        // must not book a return.
        const data =
          order?.orderPlacedAt &&
          cancelledEventFor(
            order.code,
            cancelled,
            lines.map((l) => ({
              id: l.id,
              productVariantId: l.productVariantId,
              sku: l.productVariant.sku,
            })),
            order.orderPlacedAt,
          );
        if (data) {
          await enqueue(
            repo.manager,
            createEvent('commerce.order.cancelled', 'commerce', data),
            env.DB_SCHEMA,
          );
        }
      },
    });

    // Items added to a placed order (dashboard: modify order). The modification lines carry
    // the added quantity per order line; reductions are written as cancellations above.
    this.eventBus.registerBlockingEventHandler({
      event: HistoryEntryEvent,
      id: 'zero7-order-modified-outbox',
      handler: async (e) => {
        const input = typeof e.input === 'object' ? e.input : undefined;
        const modificationId = (input?.data as { modificationId?: string | number } | undefined)
          ?.modificationId;
        if (
          e.historyType !== 'order' ||
          e.type !== 'created' ||
          input?.type !== 'ORDER_MODIFIED' ||
          modificationId === undefined
        ) {
          return;
        }
        const repo = this.connection.getRepository(e.ctx, OrderModification);
        const modification = await repo.findOne({
          where: { id: modificationId },
          relations: { order: true, lines: { orderLine: { productVariant: true } } },
        });
        if (!modification?.order.orderPlacedAt) {
          return;
        }
        const allocations = await this.connection.getRepository(e.ctx, Allocation).find({
          where: { orderLine: { id: In(modification.lines.map((l) => l.orderLineId)) } },
          relations: { orderLine: true },
        });
        const locationOf = await this.locationOf();
        const data = modifiedEventFor(
          modification.order.code,
          modification.lines.map((l) => ({ orderLineId: l.orderLineId, quantity: l.quantity })),
          modification.lines.map((l) => ({
            id: l.orderLineId,
            productVariantId: l.orderLine.productVariantId,
            sku: l.orderLine.productVariant.sku,
          })),
          allocations.map((a) => ({
            id: a.id,
            orderLineId: a.orderLine.id,
            location: locationOf(a.stockLocationId),
            quantity: a.quantity,
          })),
        );
        if (data) {
          await enqueue(
            repo.manager,
            createEvent('commerce.order.modified', 'commerce', data),
            env.DB_SCHEMA,
          );
          await addPlaced(repo.manager, data.lines, env.DB_SCHEMA);
        }
      },
    });

    if (this.processContext.isWorker) {
      await this.startRelay();
    }
  }

  private async startRelay(): Promise<void> {
    if (!env.NATS_URL) {
      Logger.warn('NATS_URL not set: events stay in the outbox', loggerCtx);
      return;
    }
    const nc = await connectNats({
      servers: env.NATS_URL,
      user: env.NATS_USER,
      pass: env.NATS_PASSWORD,
      name: 'zero7-commerce-worker',
      tlsCaFile: env.NATS_TLS_CA_FILE,
    });
    this.closeNats = () => nc.drain();
    await ensureStreams(nc, [streamFor('commerce')]);
    const raw = this.connection.rawConnection;
    const db: Db = { transaction: (fn) => raw.transaction((manager) => fn(manager)) };
    this.relay = new OutboxRelay({
      db,
      publish: jetStreamPublisher(nc),
      schema: env.DB_SCHEMA,
      logger: {
        warn: (message, meta) => Logger.warn(`${message} ${JSON.stringify(meta ?? {})}`, loggerCtx),
      },
    });
    this.relay.start();

    const consumer = await consume({
      nc,
      stream: 'INVENTORY',
      durable: 'commerce-stock',
      types: ['inventory.stock.changed'],
      // Locations are resolved per event, not at start-up: on a fresh database (before
      // populate) a missing location only delays the event (nak with back-off) instead
      // of crash-looping the whole worker.
      handle: async (event) => {
        const locations = await this.stockLocations();
        const data = (event as Envelope<'inventory.stock.changed'>).data;
        await handleOnce(
          db,
          'commerce',
          event,
          async (tx, e) => {
            await applyStockChanged(
              tx,
              e as Envelope<'inventory.stock.changed'>,
              locations,
              env.DB_SCHEMA,
            );
          },
          env.DB_SCHEMA,
        );
        // After the commit, and again on a redelivery (the inbox then skips the handler):
        // as long as this snapshot is the newest applied one, the index must reflect it.
        if (await this.isCurrentRevision(data.variantId, data.revision)) {
          await this.reindex(data.variantId);
        }
      },
      logger: {
        warn: (message, meta) => Logger.warn(`${message} ${JSON.stringify(meta ?? {})}`, loggerCtx),
      },
    });
    this.stopConsumer = consumer.stop;
    Logger.info('outbox relay and stock sync started', loggerCtx);
  }

  private async isCurrentRevision(variantId: string, revision: number): Promise<boolean> {
    const schema = env.DB_SCHEMA.replaceAll('"', '""');
    const rows: { revision: string }[] = await this.connection.rawConnection.query(
      `SELECT "revision" FROM "${schema}"."zero7_stock_revision" WHERE "productVariantId" = $1::int`,
      [variantId],
    );
    return rows[0] !== undefined && Number(rows[0].revision) === revision;
  }

  /**
   * The stock mirror writes SQL directly, so Vendure's own stock events do not fire;
   * this refreshes the search index after the commit. All variants of the product: the
   * index also keeps a product-level in-stock flag on every variant.
   */
  private async reindex(variantId: string): Promise<void> {
    const repo = this.connection.rawConnection.getRepository(ProductVariant);
    const variant = await repo.findOne({ where: { id: variantId } });
    if (!variant) return;
    const siblings = await repo.find({
      where: { productId: variant.productId, deletedAt: IsNull() },
    });
    const ctx = await this.requestContexts.create({ apiType: 'admin' });
    await this.eventBus.publish(new ProductVariantEvent(ctx, siblings, 'updated'));
  }

  /** Maps a Vendure stock location id to the inventory location (undefined: another location). */
  private async locationOf(): Promise<(id: string | number) => 'shop' | 'storeroom' | undefined> {
    const ids = await this.stockLocations();
    return (id) =>
      String(id) === String(ids.shop)
        ? 'shop'
        : String(id) === String(ids.storeroom)
          ? 'storeroom'
          : undefined;
  }

  /** Vendure stock locations by name (populate.ts creates "Laden" and "Lager"); cached once found. */
  private async stockLocations(): Promise<LocationIds> {
    if (this.locations) {
      return this.locations;
    }
    const rows = await this.connection.rawConnection
      .getRepository(StockLocation)
      .find({ where: { name: In([env.STOCK_LOCATION_SHOP, env.STOCK_LOCATION_STOREROOM]) } });
    const id = (name: string) => {
      const loc = rows.find((r) => r.name === name);
      if (!loc) throw new Error(`stock location "${name}" not found`);
      return loc.id;
    };
    this.locations = {
      shop: id(env.STOCK_LOCATION_SHOP),
      storeroom: id(env.STOCK_LOCATION_STOREROOM),
    };
    return this.locations;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stopConsumer?.();
    await this.relay?.stop();
    await this.closeNats?.();
  }
}
