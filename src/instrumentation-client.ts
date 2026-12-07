/**
 * DevVault — Next.js 15 Client Instrumentation
 *
 * Initializes Sentry on the browser only when NEXT_PUBLIC_SENTRY_DSN is
 * configured and valid. Remains safely inert otherwise.
 */

import * as Sentry from '@sentry/nextjs';
import {
  createSentryTelemetrySink,
  resolveSentryDsn,
  resolveSentryEnvironment,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
} from '@/lib/observability/sentry-config';
import { registerTelemetrySink } from '@/lib/observability/telemetry';

const dsn = resolveSentryDsn(true);

if (dsn) {
  Sentry.init({
    dsn,
    enabled: true,
    environment: resolveSentryEnvironment(),
    tracesSampleRate: 0.1,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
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

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
