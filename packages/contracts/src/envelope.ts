import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  definitionOf,
  isEventType,
  type EventData,
  type EventInput,
  type EventType,
} from './events.js';

/** Producing services; each owns one JetStream stream (see streams.ts). */
export const services = ['commerce', 'inventory', 'pos', 'notification'] as const;
export type Service = (typeof services)[number];

const envelopeSchema = z.object({
  id: z.uuid(),
  type: z.string().min(1),
  version: z.number().int().positive(),
  occurredAt: z.iso.datetime({ offset: true }),
  source: z.enum(services),
  data: z.unknown(),
});

export interface Envelope<T extends EventType = EventType> {
  /** Unique event id; also the NATS message id for de-duplication. */
  id: string;
  type: T;
  version: number;
  occurredAt: string;
  source: Service;
  data: EventData<T>;
}

/** Creates a validated event; throws if the payload does not match the contract. */
export function createEvent<T extends EventType>(
  type: T,
  source: Service,
  data: EventInput<T>,
  now: Date = new Date(),
): Envelope<T> {
  if (!type.startsWith(`${source}.`)) {
    throw new Error(`service ${source} must not publish ${type}`);
  }
  const def = definitionOf(type);
  return {
    id: randomUUID(),
    type,
    version: def.version,
    occurredAt: now.toISOString(),
    source,
    data: def.data.parse(data) as EventData<T>,
  };
}

export type ParseResult =
  | { ok: true; event: Envelope }
  | { ok: false; reason: 'invalid' | 'unknown-type' | 'unknown-version'; detail: string };

/**
 * Parses and validates a received event. Unknown types or versions are not
 * errors of the consumer: they are reported so it can skip them.
 */
export function parseEvent(raw: unknown): ParseResult {
  const env = envelopeSchema.safeParse(raw);
  if (!env.success) {
    return { ok: false, reason: 'invalid', detail: z.prettifyError(env.error) };
  }
  const { type, version } = env.data;
  if (!isEventType(type)) {
    return { ok: false, reason: 'unknown-type', detail: type };
  }
  const def = definitionOf(type);
  if (def.version !== version) {
    return { ok: false, reason: 'unknown-version', detail: `${type} v${version}` };
  }
  if (env.data.source !== type.split('.')[0]) {
    return { ok: false, reason: 'invalid', detail: `${type} from ${env.data.source}` };
  }
  const data = def.data.safeParse(env.data.data);
  if (!data.success) {
    return { ok: false, reason: 'invalid', detail: z.prettifyError(data.error) };
  }
  return { ok: true, event: { ...env.data, type, data: data.data } as Envelope };
}
