/**
 * DevVault — Sentry Server Runtime Configuration
 *
 * Initializes Sentry for Node.js server routes only when SENTRY_DSN (or
 * NEXT_PUBLIC_SENTRY_DSN) is configured. Remains inert in local dev/CI without DSN.
 */

import * as Sentry from '@sentry/nextjs';
import {
  createSentryTelemetrySink,
  resolveSentryDsn,
  resolveSentryEnvironment,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
} from './src/lib/observability/sentry-config';
import { registerTelemetrySink } from './src/lib/observability/telemetry';

const dsn = resolveSentryDsn(false);

if (dsn) {
  Sentry.init({
    dsn,
    enabled: true,
    environment: resolveSentryEnvironment(),
    tracesSampleRate: 0.1,
    beforeSend(event) {
      return sanitizeSentryEvent(event);
    },
    beforeBreadcrumb(breadcrumb) {
      return sanitizeSentryBreadcrumb(breadcrumb);
    },
  });

  registerTelemetrySink(createSentryTelemetrySink(Sentry, true));
} else {
  registerTelemetrySink(null);
}
