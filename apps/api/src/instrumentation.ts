/**
 * OpenTelemetry (herstellerneutral): Traces und Logs per OTLP an einen beliebigen
 * Collector – Grafana/Tempo, Jaeger, Azure Monitor, Google Cloud Trace, AWS X-Ray, Datadog …
 *
 * Wird vor dem Server geladen: node --require ./dist/instrumentation.js dist/index.js
 * Aktiv nur, wenn OTEL_EXPORTER_OTLP_ENDPOINT gesetzt ist. Weitere Einstellungen über die
 * Standard-Variablen OTEL_SERVICE_NAME, OTEL_RESOURCE_ATTRIBUTES, OTEL_EXPORTER_OTLP_HEADERS.
 */
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { getSdkConfiguration } from '@vendure/telemetry-plugin/preload';

if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
  process.env.OTEL_LOGS_EXPORTER ??= 'otlp';
  const sdk = new NodeSDK(
    getSdkConfiguration({
      config: {
        spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter())],
        logRecordProcessors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
      },
    }),
  );
  sdk.start();
  const shutdown = () => {
    sdk.shutdown().catch((err: unknown) => console.error('OpenTelemetry shutdown', err));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
