import type { Service } from './envelope.js';

/** One JetStream stream per producing service; subjects equal the event types. */
export interface StreamDefinition {
  name: string;
  subjects: string[];
}

export function streamFor(service: Service): StreamDefinition {
  return { name: service.toUpperCase(), subjects: [`${service}.>`] };
}

export const streams: StreamDefinition[] = (['commerce', 'inventory', 'pos'] as const).map(
  streamFor,
);
