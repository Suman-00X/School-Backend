/* Test preload for test/helpers/tracing-child.js (suite 70): tracing on, as
   src/common/observability/tracing.register.js starts it, but with an in-memory exporter
   instead of OTLP (so no collector and no network). */
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { startTracing } from "../../src/common/observability/tracing.js";

globalThis.testSpanExporter = new InMemorySpanExporter();
await startTracing({ service: "school-api", exporter: globalThis.testSpanExporter });
