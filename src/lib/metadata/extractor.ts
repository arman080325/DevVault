/**
 * DevVault — Core Metadata Extractor Engine
 * 
 * Coordinates URL validation, cache resolution, priority-based provider selection,
 * specialized platform execution, graceful fallback, and field-level metadata merging.
 */

import { emitTelemetry } from '../observability/telemetry';
import { CancelledError, MetadataError, ProviderError, TimeoutError } from './errors';
import { metadataCache } from './metadata-cache';
import { githubProvider } from './providers/github.provider';
import { instagramProvider } from './providers/instagram.provider';
import { MetadataProvider } from './providers/types';
import { websiteProvider } from './providers/website.provider';
import { youtubeProvider } from './providers/youtube.provider';
import { MetadataExtractionOptions, NormalizedMetadata } from './types';
import { validateUrlStructure } from './url-validator';

/**
 * Merges primary provider metadata with fallback metadata using strict precedence:
 * Never replaces an existing non-empty value with a null or lower-quality value.
 */
export function mergeMetadata(
  primary: NormalizedMetadata,
  fallback: NormalizedMetadata
): NormalizedMetadata {
  const mergedWarnings = Array.from(
    new Set([...(primary.warnings || []), ...(fallback.warnings || [])])
  );

  const title = primary.title || fallback.title;
  const description = primary.description || fallback.description;
  const image = primary.image || fallback.image;
  const author = primary.author || fallback.author;
  const publishedAt = primary.publishedAt || fallback.publishedAt;
  const siteName = primary.siteName || fallback.siteName;

  // Derive status from merged availability
  let extractionStatus = primary.extractionStatus;
  if (extractionStatus === 'manual_required' && title && (description || image)) {
    extractionStatus = 'partial';
  }

  const confidence = Math.min(
    1.0,
    Math.max(primary.confidence, fallback.confidence)
  );

  return {
    title,
    description,
    image,
    siteName,
    sourceUrl: primary.sourceUrl,
    canonicalUrl: primary.canonicalUrl || fallback.canonicalUrl,
    platform: primary.platform !== 'WEBSITE' ? primary.platform : fallback.platform,
    contentType: primary.contentType || fallback.contentType,
    author,
    publishedAt,
    extractionStatus,
    confidence,
    extractedAt: primary.extractedAt,
    warnings: mergedWarnings.length > 0 ? mergedWarnings : undefined,
  };
}

export const DEFAULT_GLOBAL_EXTRACTION_DEADLINE_MS = 8000;
const MIN_DEADLINE_MS = 250;
const MAX_DEADLINE_MS = 25000;

export function resolveGlobalExtractionDeadlineMs(requestedTimeoutMs?: number): number {
  let configured = DEFAULT_GLOBAL_EXTRACTION_DEADLINE_MS;
  const rawEnv = process.env.METADATA_EXTRACTION_DEADLINE_MS;
  if (rawEnv) {
    const parsed = Number(rawEnv);
    if (Number.isFinite(parsed) && parsed >= MIN_DEADLINE_MS && parsed <= MAX_DEADLINE_MS) {
      configured = Math.floor(parsed);
    }
  }
  if (typeof requestedTimeoutMs === 'number' && Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs > 0) {
    return Math.min(configured, Math.max(1, Math.floor(requestedTimeoutMs)));
  }
  return configured;
}

function raceWithDeadlineSignal<T>(
  work: Promise<T>,
  signal: AbortSignal,
  getAbortReason: () => 'timeout' | 'cancelled' | null
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(
      getAbortReason() === 'cancelled'
        ? new CancelledError('The metadata extraction request was cancelled.')
        : new TimeoutError('Metadata extraction exceeded global deadline.')
    );
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(
        getAbortReason() === 'cancelled'
          ? new CancelledError('The metadata extraction request was cancelled.')
          : new TimeoutError('Metadata extraction exceeded global deadline.')
      );
    };

    signal.addEventListener('abort', onAbort, { once: true });

    work.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        reject(err);
      }
    );
  });
}

export class MetadataExtractor {
  private providers: MetadataProvider[] = [];

  constructor() {
    // Register specialized providers in priority order
    this.registerProvider(githubProvider);     // Priority 30
    this.registerProvider(youtubeProvider);    // Priority 20
    this.registerProvider(instagramProvider);  // Priority 15
    this.registerProvider(websiteProvider);    // Priority 0 (Fallback)
  }

  /**
   * Registers a provider into the pipeline, maintaining priority descending order.
   */
  registerProvider(provider: MetadataProvider): void {
    this.providers = this.providers.filter((p) => p.name !== provider.name);
    this.providers.push(provider);
    this.providers.sort((a, b) => b.priority - a.priority);
  }

  /**
   * Returns list of currently registered provider names in priority order.
   */
  getRegisteredProviders(): string[] {
    return this.providers.map((p) => p.name);
  }

  /**
   * Returns a specific registered provider by name.
   */
  getProvider(name: string): MetadataProvider | undefined {
    return this.providers.find((p) => p.name === name);
  }

  /**
   * Main entry point for metadata extraction with global deadline enforcement,
   * in-flight deduplication, priority selection, and bounded fallback.
   */
  async extract(
    rawUrl: string,
    options?: MetadataExtractionOptions
  ): Promise<NormalizedMetadata> {
    if (options?.signal?.aborted) {
      throw new CancelledError('The metadata extraction request was cancelled.');
    }

    // 1. Strict early URL validation
    const parsedUrl = validateUrlStructure(rawUrl);

    // 2. Cache Lookup
    if (!options?.skipCache) {
      const cached = metadataCache.get(rawUrl);
      if (cached) {
        return cached;
      }
    }

    const runExtraction = async (): Promise<NormalizedMetadata> => {
      // 3. Provider Selection: Pick highest-priority matching provider
      const provider = this.providers.find((p) => p.supports(parsedUrl));
      if (!provider) {
        throw new ProviderError(
          'Engine',
          `No suitable metadata provider found for URL "${rawUrl}".`
        );
      }

      // 4. Shared Global Deadline & Cancellation Controller (RT-02)
      const totalBudgetMs = resolveGlobalExtractionDeadlineMs(options?.timeoutMs);
      const deadlineAt =
        typeof options?.deadlineAt === 'number' && Number.isFinite(options.deadlineAt)
          ? options.deadlineAt
          : Date.now() + totalBudgetMs;

      const remainingAtStart = deadlineAt - Date.now();
      if (remainingAtStart <= 0) {
        throw new TimeoutError('Metadata extraction exceeded global deadline.');
      }

      const requestController = new AbortController();
      let abortReason: 'timeout' | 'cancelled' | null = null;

      const onExternalAbort = () => {
        abortReason = 'cancelled';
        requestController.abort();
      };
      options?.signal?.addEventListener('abort', onExternalAbort, { once: true });

      const deadlineTimer = setTimeout(() => {
        abortReason = 'timeout';
        requestController.abort();
      }, remainingAtStart);

      const getRemainingOptions = (): MetadataExtractionOptions => ({
        ...options,
        deadlineAt,
        timeoutMs: Math.max(1, deadlineAt - Date.now()),
        signal: requestController.signal,
      });

      const executePipeline = async (): Promise<NormalizedMetadata> => {
        let result: NormalizedMetadata;

        try {
          result = await provider.extract(parsedUrl, getRemainingOptions());

          // If a specialized provider succeeded with incomplete description/image
          // and enough deadline budget remains, merge with universal website extraction
          if (
            provider.name !== 'website' &&
            (!result.description || !result.image) &&
            result.extractionStatus !== 'failed' &&
            !requestController.signal.aborted &&
            deadlineAt - Date.now() > 100
          ) {
            try {
              const fallbackProvider = this.getProvider('website') ?? websiteProvider;
              const webFallback = await fallbackProvider.extract(
                parsedUrl,
                getRemainingOptions()
              );
              if (!requestController.signal.aborted) {
                result = mergeMetadata(result, webFallback);
              }
            } catch (mergeErr) {
              if (mergeErr instanceof CancelledError) {
                throw mergeErr;
              }
              // Non-fatal enrichment failure unless global deadline expired
              if (requestController.signal.aborted || Date.now() >= deadlineAt) {
                throw mergeErr instanceof TimeoutError
                  ? mergeErr
                  : new TimeoutError('Metadata extraction exceeded global deadline.');
              }
            }
          }
        } catch (primaryErr) {
          if (
            primaryErr instanceof CancelledError ||
            abortReason === 'cancelled' ||
            options?.signal?.aborted
          ) {
            throw new CancelledError('The metadata extraction request was cancelled.');
          }
          if (
            primaryErr instanceof TimeoutError &&
            (requestController.signal.aborted || Date.now() >= deadlineAt)
          ) {
            throw primaryErr;
          }

          // Fallback to universal website provider sharing remaining budget
          if (
            provider.name !== 'website' &&
            !requestController.signal.aborted &&
            deadlineAt - Date.now() > 50
          ) {
            emitTelemetry({
              event: 'metadata.provider.unavailable',
              level: 'warning',
              operation: 'provider_fallback',
              errorCode:
                primaryErr instanceof MetadataError ? primaryErr.code : 'PROVIDER_ERROR',
              metadata: {
                provider: provider.name,
                fallbackUsed: true,
              },
            });
            try {
              const fallbackProvider = this.getProvider('website') ?? websiteProvider;
              const fallbackResult = await fallbackProvider.extract(
                parsedUrl,
                getRemainingOptions()
              );
              const warnings = [
                `Specialized [${provider.name}] extraction failed (${(primaryErr as Error).message}); fell back to universal extraction.`,
                ...(fallbackResult.warnings || []),
              ];
              result = {
                ...fallbackResult,
                warnings,
              };
            } catch (fallbackErr) {
              if (fallbackErr instanceof CancelledError) {
                throw fallbackErr;
              }
              if (
                fallbackErr instanceof TimeoutError &&
                (requestController.signal.aborted || Date.now() >= deadlineAt)
              ) {
                throw fallbackErr;
              }
              if (primaryErr instanceof MetadataError) {
                throw primaryErr;
              }
              throw new ProviderError(
                provider.name,
                primaryErr instanceof Error ? primaryErr.message : 'Extraction failure'
              );
            }
          } else {
            if (primaryErr instanceof MetadataError) {
              throw primaryErr;
            }
            throw new ProviderError(
              provider.name,
              primaryErr instanceof Error ? primaryErr.message : 'Extraction failure'
            );
          }
        }

        // Guard against late resolution after abort/deadline
        if (requestController.signal.aborted) {
          throw abortReason === 'cancelled'
            ? new CancelledError('The metadata extraction request was cancelled.')
            : new TimeoutError('Metadata extraction exceeded global deadline.');
        }

        // 5. Cache result if status is not 'failed'
        if (result.extractionStatus !== 'failed') {
          metadataCache.set(rawUrl, result);
        }

        return result;
      };

      try {
        return await raceWithDeadlineSignal(
          executePipeline(),
          requestController.signal,
          () => abortReason
        );
      } finally {
        clearTimeout(deadlineTimer);
        options?.signal?.removeEventListener('abort', onExternalAbort);
      }
    };

    if (options?.skipCache) {
      return runExtraction();
    }

    // Deduplicate concurrent identical requests within this runtime instance (RT-01)
    const sharedPromise = metadataCache.dedupeInFlight(rawUrl, runExtraction);
    if (!options?.signal) {
      return sharedPromise;
    }

    // Waiter-specific cancellation race without aborting sibling waiters
    return raceWithDeadlineSignal(sharedPromise, options.signal, () => 'cancelled');
  }
}

/**
 * Global singleton metadata extractor.
 */
export const metadataExtractor = new MetadataExtractor();
