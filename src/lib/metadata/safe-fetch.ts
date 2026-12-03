/**
 * DevVault — Safe HTTP Fetcher with Connection-Level IP Pinning
 * 
 * SSRF-hardened HTTP client using Undici Agent with socket-level DNS interception,
 * connection IP pinning, manual redirect re-validation, persistent stream timeout,
 * Content-Type enforcement, and streaming body size caps.
 */

import dns from 'dns';
import net from 'net';
import { Agent, buildConnector, fetch as undiciFetch } from 'undici';
import {
  CancelledError,
  ContentTypeError,
  HTTPError,
  InvalidURLError,
  MetadataError,
  NetworkError,
  RedirectLimitError,
  SizeLimitError,
  SSRFError,
  TimeoutError,
} from './errors';
import { isForbiddenIP, validateUrlStructure } from './url-validator';

export type FetchLike = (url: string, init: Record<string, unknown>) => Promise<Response>;

export interface SafeFetchOptions {
  /** Maximum time allowed for all hops combined in ms (default: 6000) */
  timeoutMs?: number;
  /** Absolute epoch deadline (ms) shared across multi-hop/multi-provider extraction */
  deadlineAt?: number;
  /** External cancellation signal */
  signal?: AbortSignal;
  /** Maximum number of redirects allowed (default: 5) */
  maxRedirects?: number;
  /** Maximum body size allowed in bytes (default: 1,048,576 = 1MB) */
  maxBodySizeBytes?: number;
  /** User-Agent header */
  userAgent?: string;
  /** Optional fetch implementation override (for deterministic unit tests) */
  fetchImpl?: FetchLike;
}

export interface SafeFetchResult {
  html: string;
  finalUrl: string;
  statusCode: number;
  headers: Record<string, string>;
  redirectCount: number;
}

const DEFAULT_TIMEOUT_MS = 6000;
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_MAX_BODY_SIZE_BYTES = 1024 * 1024; // 1MB
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (compatible; DevVaultBot/1.0; +https://devvault.app/bot)';

/**
 * Cancels/drains an unconsumed response body stream so underlying sockets are released.
 */
async function cancelResponseBody(response: Response | null | undefined): Promise<void> {
  try {
    if (response?.body && !response.bodyUsed) {
      await response.body.cancel();
    }
  } catch {
    // Best-effort cleanup
  }
}

/**
 * Computes remaining time budget for the current hop, respecting both per-call
 * timeoutMs and any shared request-level deadlineAt.
 */
export function computeRemainingTimeoutMs(
  startTime: number,
  requestedTimeoutMs: number,
  deadlineAt?: number
): number {
  const now = Date.now();
  const localRemaining = requestedTimeoutMs - (now - startTime);
  if (typeof deadlineAt === 'number' && Number.isFinite(deadlineAt)) {
    return Math.min(localRemaining, deadlineAt - now);
  }
  return localRemaining;
}

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ECONNABORTED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function isTlsErrorCode(code: string): boolean {
  return (
    code.startsWith('ERR_TLS') ||
    code.startsWith('CERT_') ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN'
  );
}

/**
 * Maps internal network/abort/DNS errors to sanitized MetadataError subclasses
 * without leaking internal IPs, ports, or stack traces to API callers.
 */
function classifyFetchError(
  err: unknown,
  resolvedUrlString: string,
  timeoutMs: number,
  abortReason: 'timeout' | 'cancelled' | null,
  externalSignal?: AbortSignal
): never {
  if (abortReason === 'cancelled' || externalSignal?.aborted) {
    throw new CancelledError('The metadata extraction request was cancelled.');
  }
  if (err instanceof MetadataError) {
    throw err;
  }

  const cause = (err as { cause?: Error & { code?: string } })?.cause;
  if (cause instanceof MetadataError) {
    throw cause;
  }

  const isAbort =
    (err instanceof Error && err.name === 'AbortError') ||
    (cause instanceof Error && cause.name === 'AbortError');
  if (isAbort) {
    throw new TimeoutError(`Fetching "${resolvedUrlString}" timed out after ${timeoutMs}ms.`);
  }

  const errCode =
    (cause as NodeJS.ErrnoException | undefined)?.code ||
    (err as NodeJS.ErrnoException | undefined)?.code ||
    '';

  if (errCode === 'ENOTFOUND' || errCode === 'EAI_AGAIN') {
    throw new InvalidURLError('Hostname could not be resolved.');
  }

  if (isTlsErrorCode(errCode)) {
    console.warn('[SafeFetch] Upstream TLS error:', {
      code: errCode,
      message: err instanceof Error ? err.message : String(err),
    });
    throw new NetworkError('Upstream TLS certificate verification failed.');
  }

  if (NETWORK_ERROR_CODES.has(errCode) || err instanceof TypeError) {
    console.warn('[SafeFetch] Upstream network error:', {
      code: errCode || 'FETCH_ERROR',
      message: err instanceof Error ? err.message : String(err),
    });
    throw new NetworkError('Upstream server connection failed.');
  }

  console.warn('[SafeFetch] Unexpected transport error:', {
    code: errCode || 'UNKNOWN',
    message: err instanceof Error ? err.message : String(err),
  });
  throw new NetworkError('Upstream network request failed.');
}

async function readBodyWithSizeCap(
  body: ReadableStream<Uint8Array>,
  maxBodySizeBytes: number,
  getAbortReason: () => 'timeout' | 'cancelled' | null,
  externalSignal?: AbortSignal
): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let receivedBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      if (value) {
        receivedBytes += value.length;
        if (receivedBytes > maxBodySizeBytes) {
          await reader.cancel('Size limit exceeded');
          throw new SizeLimitError(
            `Response payload exceeded maximum allowed limit of ${maxBodySizeBytes} bytes.`
          );
        }
        chunks.push(value);
      }
    }
  } catch (streamErr) {
    if (streamErr instanceof MetadataError) {
      throw streamErr;
    }
    if (getAbortReason() === 'cancelled' || externalSignal?.aborted) {
      throw new CancelledError('The metadata extraction request was cancelled.');
    }
    if (
      (streamErr instanceof Error && streamErr.name === 'AbortError') ||
      (streamErr as { name?: string })?.name === 'AbortError'
    ) {
      throw new TimeoutError('Streaming response body timed out.');
    }
    throw new NetworkError('Failed while reading upstream response stream.');
  }

  const totalBuffer = new Uint8Array(receivedBytes);
  let offset = 0;
  for (const chunk of chunks) {
    totalBuffer.set(chunk, offset);
    offset += chunk.length;
  }
  return totalBuffer;
}

/**
 * Creates an Undici connector that intercepts DNS resolution at the exact moment
 * of outbound TCP/TLS socket creation.
 * 
 * - Resolves all DNS records for the host.
 * - Inspects every returned IP against SSRF blacklists.
 * - Pins the connection strictly to the first validated IP address.
 * - Preserves TLS Server Name Indication (SNI) and HTTP Host header.
 * 
 * This completely eliminates the TOCTOU / DNS rebinding window.
 */
function createSafeConnector() {
  const safeLookup: net.LookupFunction = (
    hostname: string,
    _opts: dns.LookupOptions,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | dns.LookupAddress[],
      family?: number
    ) => void
  ) => {
    const cleanHost =
      hostname.startsWith('[') && hostname.endsWith(']')
        ? hostname.slice(1, -1)
        : hostname.toLowerCase().trim();

    // 1. Literal IP check
    const ipFamily = net.isIP(cleanHost);
    if (ipFamily !== 0) {
      if (isForbiddenIP(cleanHost)) {
        return callback(
          new SSRFError(`Access to IP address "${cleanHost}" is prohibited.`) as unknown as NodeJS.ErrnoException,
          ''
        );
      }
      return callback(null, [{ address: cleanHost, family: ipFamily }]);
    }

    // 2. Prohibited internal hostnames check
    if (
      cleanHost === 'localhost' ||
      cleanHost.endsWith('.localhost') ||
      cleanHost.endsWith('.local') ||
      cleanHost.endsWith('.internal') ||
      cleanHost === 'metadata.google.internal' ||
      cleanHost === 'instance-data'
    ) {
      return callback(
        new SSRFError(`Access to internal hostname "${cleanHost}" is prohibited.`) as unknown as NodeJS.ErrnoException,
        ''
      );
    }

    // 3. Socket-level DNS resolution
    dns.lookup(cleanHost, { all: true }, (err, addresses) => {
      if (err) {
        return callback(err, '');
      }

      if (!addresses || addresses.length === 0) {
        return callback(
          new InvalidURLError(`Unable to resolve hostname "${cleanHost}".`) as unknown as NodeJS.ErrnoException,
          ''
        );
      }

      // 4. Validate ALL returned IP addresses before socket dialing
      for (const record of addresses) {
        if (isForbiddenIP(record.address)) {
          return callback(
            new SSRFError(
              `Security violation: hostname "${cleanHost}" resolved to prohibited address "${record.address}".`
            ) as unknown as NodeJS.ErrnoException,
            ''
          );
        }
      }

      // 5. Pin connection to the first validated address
      const pinned = addresses[0];
      callback(null, [{ address: pinned.address, family: pinned.family }]);
    });
  };

  return buildConnector({
    lookup: safeLookup,
  });
}

/**
 * Shared Undici Agent instance configured with the secure connector.
 */
export const safeAgent = new Agent({
  connect: createSafeConnector(),
});

/**
 * Validates whether the content-type is an acceptable HTML/markup format.
 */
function isValidHtmlContentType(contentTypeHeader: string | null): boolean {
  if (!contentTypeHeader) {
    return true; // Will verify body markup in parser
  }
  const lower = contentTypeHeader.toLowerCase();
  return (
    lower.includes('text/html') ||
    lower.includes('application/xhtml+xml') ||
    lower.includes('text/xml')
  );
}

/**
 * Safely fetches a web page with connection-level IP pinning, streaming size limits,
 * multi-hop manual redirect validation, and persistent timeout protection.
 */
export async function safeFetch(
  targetUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResult> {
  if (options.signal?.aborted) {
    throw new CancelledError('The metadata extraction request was cancelled.');
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const maxBodySizeBytes = options.maxBodySizeBytes ?? DEFAULT_MAX_BODY_SIZE_BYTES;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const fetchFn: FetchLike =
    options.fetchImpl ?? (undiciFetch as unknown as FetchLike);

  let currentUrl = targetUrl;
  let redirectCount = 0;
  const startTime = Date.now();

  while (true) {
    if (options.signal?.aborted) {
      throw new CancelledError('The metadata extraction request was cancelled.');
    }

    // 1. Validate URL structure on every hop (scheme, ports, credentials, dangerous hostnames)
    const validatedUrl = validateUrlStructure(currentUrl);
    const resolvedUrlString = validatedUrl.href;

    // 2. Compute remaining time budget across all hops and shared deadline
    const remainingTimeout = computeRemainingTimeoutMs(
      startTime,
      timeoutMs,
      options.deadlineAt
    );
    if (remainingTimeout <= 0) {
      throw new TimeoutError(`Request exceeded total timeout threshold of ${timeoutMs}ms.`);
    }

    const abortController = new AbortController();
    let abortReason: 'timeout' | 'cancelled' | null = null;
    const onExternalAbort = () => {
      abortReason = 'cancelled';
      abortController.abort();
    };
    options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const timer = setTimeout(() => {
      abortReason = 'timeout';
      abortController.abort();
    }, remainingTimeout);

    try {
      // 3. Connect via safeAgent (with connection-level IP pinning and DNS SSRF defense)
      let response: Response;
      try {
        response = await fetchFn(resolvedUrlString, {
          method: 'GET',
          headers: {
            'User-Agent': userAgent,
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            'Cache-Control': 'no-cache',
          },
          redirect: 'manual',
          signal: abortController.signal,
          dispatcher: safeAgent,
        });
      } catch (err: unknown) {
        classifyFetchError(err, resolvedUrlString, timeoutMs, abortReason, options.signal);
      }

      // 4. Handle Redirects (301, 302, 303, 307, 308)
      const isRedirect =
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308;

      if (isRedirect) {
        const location = response.headers.get('location');
        await cancelResponseBody(response);

        redirectCount++;
        if (redirectCount > maxRedirects) {
          throw new RedirectLimitError(
            `Exceeded maximum redirect limit of ${maxRedirects} hops.`
          );
        }

        if (!location) {
          throw new HTTPError(
            `Redirect status ${response.status} returned without Location header.`,
            response.status
          );
        }

        try {
          const nextUrl = new URL(location, resolvedUrlString).href;
          currentUrl = nextUrl;
          continue;
        } catch {
          throw new HTTPError(
            `Invalid redirect location header received: "${location}"`,
            response.status
          );
        }
      }

      // 5. Validate HTTP Status
      if (!response.ok) {
        await cancelResponseBody(response);
        throw new HTTPError(
          `Remote server responded with HTTP status ${response.status} (${response.statusText}).`,
          response.status
        );
      }

      // 6. Enforce Content-Type
      const contentType = response.headers.get('content-type');
      if (!isValidHtmlContentType(contentType)) {
        await cancelResponseBody(response);
        throw new ContentTypeError(
          `Server returned unsupported Content-Type "${contentType || 'unknown'}". Only HTML documents are supported.`
        );
      }

      // 7. Check Content-Length header if present
      const contentLength = response.headers.get('content-length');
      if (contentLength) {
        const parsedLength = parseInt(contentLength, 10);
        if (!isNaN(parsedLength) && parsedLength > maxBodySizeBytes) {
          await cancelResponseBody(response);
          throw new SizeLimitError(
            `Response Content-Length (${parsedLength} bytes) exceeds maximum limit of ${maxBodySizeBytes} bytes.`
          );
        }
      }

      // 8. Stream Body with byte counter (TIMER REMAINS ARMED UNTIL FULL READ IS COMPLETE)
      const body = response.body;
      if (!body) {
        return {
          html: '',
          finalUrl: resolvedUrlString,
          statusCode: response.status,
          headers: Object.fromEntries(response.headers.entries()),
          redirectCount,
        };
      }

      const totalBuffer = await readBodyWithSizeCap(
        body,
        maxBodySizeBytes,
        () => abortReason,
        options.signal
      );

      const decoder = new TextDecoder('utf-8', { fatal: false });
      const html = decoder.decode(totalBuffer);

      return {
        html,
        finalUrl: resolvedUrlString,
        statusCode: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        redirectCount,
      };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}

export interface SafeFetchJsonOptions {
  /** Maximum time allowed in ms (default: 6000) */
  timeoutMs?: number;
  /** Absolute epoch deadline (ms) shared across multi-hop/multi-provider extraction */
  deadlineAt?: number;
  /** External cancellation signal */
  signal?: AbortSignal;
  /** Maximum number of redirects allowed (default: 5) */
  maxRedirects?: number;
  /** Maximum body size allowed in bytes (default: 524,288 = 512KB) */
  maxBodySizeBytes?: number;
  /** User-Agent header */
  userAgent?: string;
  /** Custom request headers */
  headers?: Record<string, string>;
  /** Optional fetch implementation override (for deterministic unit tests) */
  fetchImpl?: FetchLike;
}

export interface SafeFetchJsonResult<T> {
  data: T;
  statusCode: number;
  headers: Record<string, string>;
  finalUrl: string;
}

const DEFAULT_JSON_MAX_BODY_SIZE_BYTES = 512 * 1024; // 512KB

/**
 * Validates whether the content-type is an acceptable JSON format.
 */
function isValidJsonContentType(contentTypeHeader: string | null): boolean {
  if (!contentTypeHeader) {
    return true;
  }
  const lower = contentTypeHeader.toLowerCase();
  return (
    lower.includes('application/json') ||
    lower.includes('application/problem+json') ||
    lower.includes('text/javascript') ||
    lower.includes('application/javascript') ||
    lower.includes('+json') ||
    lower.includes('text/plain')
  );
}

/**
 * Safely fetches a JSON API or oEmbed endpoint with connection-level IP pinning,
 * Content-Type verification, streaming body size cap, and strict timeouts.
 */
export async function safeFetchJson<T>(
  targetUrl: string,
  options: SafeFetchJsonOptions = {}
): Promise<SafeFetchJsonResult<T>> {
  if (options.signal?.aborted) {
    throw new CancelledError('The metadata extraction request was cancelled.');
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const maxBodySizeBytes =
    options.maxBodySizeBytes ?? DEFAULT_JSON_MAX_BODY_SIZE_BYTES;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const fetchFn: FetchLike =
    options.fetchImpl ?? (undiciFetch as unknown as FetchLike);

  let currentUrl = targetUrl;
  let redirectCount = 0;
  const startTime = Date.now();

  while (true) {
    if (options.signal?.aborted) {
      throw new CancelledError('The metadata extraction request was cancelled.');
    }

    // 1. Validate URL structure on every hop
    const validatedUrl = validateUrlStructure(currentUrl);
    const resolvedUrlString = validatedUrl.href;

    // 2. Compute remaining time budget
    const remainingTimeout = computeRemainingTimeoutMs(
      startTime,
      timeoutMs,
      options.deadlineAt
    );
    if (remainingTimeout <= 0) {
      throw new TimeoutError(`Request exceeded total timeout threshold of ${timeoutMs}ms.`);
    }

    const abortController = new AbortController();
    let abortReason: 'timeout' | 'cancelled' | null = null;
    const onExternalAbort = () => {
      abortReason = 'cancelled';
      abortController.abort();
    };
    options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const timer = setTimeout(() => {
      abortReason = 'timeout';
      abortController.abort();
    }, remainingTimeout);

    try {
      // 3. Connect via safeAgent (with connection-level IP pinning and DNS SSRF defense)
      const requestHeaders: Record<string, string> = {
        'User-Agent': userAgent,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Cache-Control': 'no-cache',
        ...(options.headers || {}),
      };

      let response: Response;
      try {
        response = await fetchFn(resolvedUrlString, {
          method: 'GET',
          headers: requestHeaders,
          redirect: 'manual',
          signal: abortController.signal,
          dispatcher: safeAgent,
        });
      } catch (err: unknown) {
        classifyFetchError(err, resolvedUrlString, timeoutMs, abortReason, options.signal);
      }

      // 4. Handle Redirects (301, 302, 303, 307, 308)
      const isRedirect =
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308;

      if (isRedirect) {
        const location = response.headers.get('location');
        await cancelResponseBody(response);

        redirectCount++;
        if (redirectCount > maxRedirects) {
          throw new RedirectLimitError(
            `Exceeded maximum redirect limit of ${maxRedirects} hops.`
          );
        }

        if (!location) {
          throw new HTTPError(
            `Redirect status ${response.status} returned without Location header.`,
            response.status
          );
        }

        try {
          const nextUrl = new URL(location, resolvedUrlString).href;
          currentUrl = nextUrl;
          continue;
        } catch {
          throw new HTTPError(
            `Invalid redirect location header received: "${location}"`,
            response.status
          );
        }
      }

      // 5. Validate HTTP Status
      if (!response.ok) {
        await cancelResponseBody(response);
        throw new HTTPError(
          `Remote API responded with HTTP status ${response.status} (${response.statusText}).`,
          response.status
        );
      }

      // 6. Enforce Content-Type
      const contentType = response.headers.get('content-type');
      if (!isValidJsonContentType(contentType)) {
        await cancelResponseBody(response);
        throw new ContentTypeError(
          `API returned unsupported Content-Type "${contentType || 'unknown'}". Only JSON responses are supported.`
        );
      }

      // 7. Check Content-Length header
      const contentLength = response.headers.get('content-length');
      if (contentLength) {
        const parsedLength = parseInt(contentLength, 10);
        if (!isNaN(parsedLength) && parsedLength > maxBodySizeBytes) {
          await cancelResponseBody(response);
          throw new SizeLimitError(
            `API response Content-Length (${parsedLength} bytes) exceeds maximum limit of ${maxBodySizeBytes} bytes.`
          );
        }
      }

      // 8. Stream Body with byte counter
      const body = response.body;
      if (!body) {
        throw new MetadataError('API returned empty response body', 'PARSING_ERROR', 422);
      }

      const totalBuffer = await readBodyWithSizeCap(
        body,
        maxBodySizeBytes,
        () => abortReason,
        options.signal
      );

      const decoder = new TextDecoder('utf-8', { fatal: false });
      const rawText = decoder.decode(totalBuffer);

      let parsedJson: T;
      try {
        parsedJson = JSON.parse(rawText) as T;
      } catch (parseErr) {
        throw new MetadataError(
          `Failed to parse response as JSON: ${(parseErr as Error).message}`,
          'PARSING_ERROR',
          422
        );
      }

      return {
        data: parsedJson,
        statusCode: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        finalUrl: resolvedUrlString,
      };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
