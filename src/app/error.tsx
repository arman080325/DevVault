'use client';

import React, { useEffect } from 'react';
import { captureOperationalException } from '@/lib/observability/telemetry';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    captureOperationalException(error, {
      event: 'client.error_boundary.triggered',
      operation: 'app_error_boundary',
      errorCode: error.digest || 'REACT_ERROR_BOUNDARY',
    });
  }, [error]);

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 py-12 text-center">
      <div className="max-w-md space-y-4">
        <h2 className="text-xl font-semibold tracking-tight">
          Something went wrong
        </h2>
        <p className="text-sm opacity-75">
          DevVault encountered an unexpected rendering error. Your local vault data remains safe.
        </p>
        <button
          type="button"
          onClick={() => reset()}
          className="inline-flex items-center justify-center rounded-md border px-4 py-2 text-sm font-medium transition-colors hover:opacity-80"
        >
          Try again
        </button>
      </div>
    </div>
  );
}
