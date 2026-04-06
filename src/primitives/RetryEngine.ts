import type { ILogger } from '../core/interfaces/ILogger';
import { RETRY } from '../config/constants';

export interface RetryOptions {
  maxAttempts?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  backoffMultiplier?: number;
}

const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);
const RETRYABLE_ERROR_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'ECONNREFUSED',
]);
const RETRYABLE_ERROR_NAMES = new Set(['TimeoutError', 'NetworkError', 'AbortError']);

export class RetryEngine {
  constructor(private readonly logger: ILogger) {}

  async execute<T>(
    fn: () => Promise<T>,
    options: RetryOptions = {},
    context = 'RetryEngine',
  ): Promise<T> {
    const maxAttempts = options.maxAttempts ?? RETRY.MAX_ATTEMPTS;
    const backoffMultiplier = options.backoffMultiplier ?? RETRY.BACKOFF_MULTIPLIER;
    const maxDelayMs = options.maxDelayMs ?? RETRY.MAX_DELAY_MS;

    let delayMs = options.initialDelayMs ?? RETRY.INITIAL_DELAY_MS;
    let lastError: Error | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const result = await fn();
        if (attempt > 1) {
          this.logger.info(`[${context}] Succeeded after ${attempt} attempts`);
        }
        return result;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));

        if (!this.isRetryable(err)) {
          this.logger.error(`[${context}] Non-retryable error: ${lastError.message}`);
          throw err;
        }

        if (attempt === maxAttempts) {
          this.logger.error(
            `[${context}] Failed after ${maxAttempts} attempts: ${lastError.message}`,
          );
          throw err;
        }

        const jitteredMs = Math.round(delayMs * (0.8 + Math.random() * 0.4));
        this.logger.warn(
          `[${context}] Attempt ${attempt} failed: ${lastError.message}. Retrying in ${jitteredMs}ms...`,
        );
        await this.sleep(jitteredMs);
        delayMs = Math.min(delayMs * backoffMultiplier, maxDelayMs);
      }
    }

    throw lastError ?? new Error('Unknown retry error');
  }

  private isRetryable(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const err = error as Record<string, unknown>;

    const responseStatus = (err.response as Record<string, unknown> | undefined)?.status;
    if (typeof responseStatus === 'number' && RETRYABLE_STATUS_CODES.has(responseStatus)) {
      return true;
    }

    if (typeof err.code === 'string' && RETRYABLE_ERROR_CODES.has(err.code)) return true;
    if (typeof err.name === 'string' && RETRYABLE_ERROR_NAMES.has(err.name)) return true;

    return false;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
