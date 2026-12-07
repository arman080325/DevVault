'use client';

import React, { useEffect } from 'react';
import { captureOperationalException } from '@/lib/observability/telemetry';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    captureOperationalException(error, {
      event: 'client.error_boundary.triggered',
      operation: 'global_error_boundary',
      errorCode: error.digest || 'GLOBAL_ERROR_BOUNDARY',
      levelOverride: 'fatal',
    });
  }, [error]);

  return (
    <html lang="en">
      <body className="flex min-h-screen items-center justify-center bg-[#F5F1E9] px-6 text-[#29241F]">
        <div className="max-w-md space-y-4 text-center">
          <h2 className="text-xl font-semibold">Application Error</h2>
          <p className="text-sm opacity-80">
            An unexpected error interrupted DevVault. Reload or try recovering below.
          </p>
          <button
            type="button"
            onClick={() => reset()}
            className="rounded-md bg-[#29241F] px-4 py-2 text-sm font-medium text-[#F5F1E9]"
          >
            Reload view
          </button>
        </div>
      </body>
    </html>
  );
}
