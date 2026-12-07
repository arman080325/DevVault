/**
 * DevVault — Next.js 15 Server Instrumentation Hook
 */

import * as Sentry from '@sentry/nextjs';
import { isSentryEnabled } from '@/lib/observability/sentry-config';
import { captureOperationalException } from '@/lib/observability/telemetry';

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('../sentry.server.config');
  }

  if (process.env.NEXT_RUNTIME === 'edge') {
    await import('../sentry.edge.config');
  }
}

export const onRequestError: typeof Sentry.captureRequestError = (
  err,
  request,
  context
) => {
  captureOperationalException(err, {
    event: 'server.request.unhandled_error',
    route: request.path,
    operation: context.routeType || 'request',
  });

  if (isSentryEnabled(false)) {
    return Sentry.captureRequestError(err, request, context);
  }
};
