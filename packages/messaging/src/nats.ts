import {
  AckPolicy,
  DeliverPolicy,
  jetstream,
  jetstreamManager,
  JetStreamApiCodes,
  JetStreamApiError,
  RetentionPolicy,
  StorageType,
  type JetStreamClient,
  type JsMsg,
} from '@nats-io/jetstream';
import { headers, nanos, type NatsConnection } from '@nats-io/nats-core';
import { connect } from '@nats-io/transport-node';
import {
  parseEvent,
  streams,
  type Envelope,
  type EventType,
  type StreamDefinition,
} from '@zero7/contracts';
import type { Logger, Publish } from './outbox.js';

export interface NatsOptions {
  servers: string;
  user?: string;
  pass?: string;
  /** Client name shown in the NATS monitoring (service name). */
  name: string;
  /** CA of the server certificate: the connection then requires TLS. */
  tlsCaFile?: string;
}

export async function connectNats(o: NatsOptions): Promise<NatsConnection> {
  return connect({
    servers: o.servers.split(','),
    name: o.name,
    user: o.user,
    pass: o.pass,
    // Replies to this login only: the server lets each user subscribe to its own prefix.
    inboxPrefix: inboxPrefix(o.user),
    ...(o.tlsCaFile ? { tls: { caFile: o.tlsCaFile } } : {}),
    maxReconnectAttempts: -1,
  });
}

/** Per-login reply subjects (nats.conf allows each user only `_INBOX_<user>.>`). */
export function inboxPrefix(user: string | undefined): string {
  return user ? `_INBOX_${user}` : '_INBOX';
}

const day = 24 * 60 * 60 * 1000;

/**
 * Creates or updates streams (idempotent); each service passes only its own stream, the
 * only one its login may manage. Events are kept for 30 days.
 */
export async function ensureStreams(
  nc: NatsConnection,
  defs: StreamDefinition[] = streams,
): Promise<void> {
  const jsm = await jetstreamManager(nc);
  for (const def of defs) {
    const config = {
      name: def.name,
      subjects: def.subjects,
      retention: RetentionPolicy.Limits,
      storage: StorageType.File,
      max_age: nanos(30 * day),
      duplicate_window: nanos(10 * 60 * 1000),
      num_replicas: 1,
    };
    try {
      await jsm.streams.info(def.name);
      await jsm.streams.update(def.name, config);
    } catch (err) {
      if (err instanceof JetStreamApiError && err.code === JetStreamApiCodes.StreamNotFound) {
        await jsm.streams.add(config);
      } else {
        throw err;
      }
    }
  }
}

/** Publisher for the outbox relay; the event id de-duplicates retries in the broker. */
export function jetStreamPublisher(nc: NatsConnection): Publish {
  const js: JetStreamClient = jetstream(nc);
  return async (subject, payload, messageId) => {
    const h = headers();
    h.set('Content-Type', 'application/json');
    await js.publish(subject, payload, { msgID: messageId, headers: h });
  };
}

export interface ConsumeOptions {
  nc: NatsConnection;
  stream: string;
  /** Durable consumer name, e.g. "inventory-orders". */
  durable: string;
  types: EventType[];
  handle: (event: Envelope) => Promise<void>;
  logger?: Logger;
  /** Default: unlimited. Valid events must not be dropped silently after a long outage. */
  maxDeliver?: number;
}

/**
 * Consumes events with a durable pull consumer. Valid events are acknowledged
 * after the handler succeeded and redelivered with back-off otherwise. Invalid
 * events or unknown versions are terminated so they cannot block the stream.
 */
export async function consume(o: ConsumeOptions): Promise<{ stop: () => Promise<void> }> {
  const jsm = await jetstreamManager(o.nc);
  const config = {
    durable_name: o.durable,
    ack_policy: AckPolicy.Explicit,
    deliver_policy: DeliverPolicy.All,
    filter_subjects: o.types,
    max_deliver: o.maxDeliver ?? -1,
    ack_wait: nanos(60_000),
  };
  // The producer creates its stream: until it ran once, wait instead of failing the start.
  for (let attempt = 1; ; attempt++) {
    try {
      await jsm.consumers.info(o.stream, o.durable);
      await jsm.consumers.update(o.stream, o.durable, config);
      break;
    } catch (err) {
      if (err instanceof JetStreamApiError && err.code === JetStreamApiCodes.ConsumerNotFound) {
        await jsm.consumers.add(o.stream, config);
        break;
      }
      if (!(err instanceof JetStreamApiError && err.code === JetStreamApiCodes.StreamNotFound)) {
        throw err;
      }
      if (attempt === 1) o.logger?.warn('stream not there yet, waiting', { stream: o.stream });
      await new Promise((resolve) => setTimeout(resolve, Math.min(attempt, 10) * 1000));
    }
  }
  const consumer = await jetstream(o.nc).consumers.get(o.stream, o.durable);
  const messages = await consumer.consume({ max_messages: 50 });
  const done = (async () => {
    for await (const m of messages) {
      await handleMessage(m, o);
    }
  })();
  return {
    stop: async () => {
      await messages.close();
      await done;
    },
  };
}

export async function handleMessage(
  m: Pick<JsMsg, 'json' | 'ack' | 'nak' | 'term' | 'info' | 'subject'>,
  o: Pick<ConsumeOptions, 'handle' | 'logger'>,
): Promise<void> {
  let raw: unknown;
  try {
    raw = m.json();
  } catch {
    o.logger?.warn('event is not JSON, dropped', { subject: m.subject });
    m.term('not json');
    return;
  }
  const parsed = parseEvent(raw);
  if (parsed.ok && parsed.event.type !== m.subject) {
    // The subject decides which consumers see a message; the envelope must agree with it.
    // (parseEvent already checks that the type belongs to the declared source.)
    o.logger?.warn('event does not match its subject, dropped', {
      subject: m.subject,
      id: parsed.event.id,
    });
    m.term('subject mismatch');
    return;
  }
  if (!parsed.ok) {
    o.logger?.warn('event dropped', {
      subject: m.subject,
      reason: parsed.reason,
      detail: parsed.detail,
    });
    m.term(parsed.reason);
    return;
  }
  try {
    await o.handle(parsed.event);
    m.ack();
  } catch (err) {
    o.logger?.warn(
      m.info.deliveryCount >= 10
        ? 'event handler keeps failing, will retry'
        : 'event handler failed, will retry',
      {
        id: parsed.event.id,
        attempt: m.info.deliveryCount,
        error: String(err),
      },
    );
    m.nak(retryDelayMs(m.info.deliveryCount));
  }
}

const retryDelaysMs = [1_000, 5_000, 30_000, 120_000, 600_000];

/** Back-off for failed handlers: 1 s, 5 s, 30 s, 2 min, then every 10 min. */
export function retryDelayMs(deliveryCount: number): number {
  return retryDelaysMs[Math.min(Math.max(deliveryCount, 1), retryDelaysMs.length) - 1] ?? 600_000;
}
