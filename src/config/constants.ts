export const RETRY = {
  MAX_ATTEMPTS: 3,
  INITIAL_DELAY_MS: 500,
  MAX_DELAY_MS: 30_000,
  BACKOFF_MULTIPLIER: 2,
} as const;

export const BROWSER = {
  VIEWPORT_WIDTH: 1280,
  VIEWPORT_HEIGHT: 720,
  DEFAULT_TIMEOUT_MS: 30_000,
} as const;

export const QUEUE = {
  DEFAULT_BATCH_SIZE: 5,
} as const;

export const CONCURRENCY = {
  RETAILERS: 20,
  DOWNLOADS: 5,
} as const;

export const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
] as const;
