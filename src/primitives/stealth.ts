import type { Browser, BrowserContext, BrowserContextOptions } from 'playwright';
import { USER_AGENTS, BROWSER } from '../config/constants';

/**
 * JavaScript injected into every page before any site script runs.
 *
 * Patches the most common signals that bot-detection systems (Cloudflare,
 * Imperva, DataDome) use to fingerprint headless Chromium:
 *   - navigator.webdriver  — clearest headless tell
 *   - window.chrome        — absent in headless, present in real Chrome
 *   - navigator.plugins    — empty list in headless
 *   - permissions.query    — returns "denied" for notifications in headless
 */
export const STEALTH_SCRIPT = `
  Object.defineProperty(navigator, 'webdriver', { get: () => undefined });

  if (!window.chrome) {
    Object.defineProperty(window, 'chrome', {
      value: { app: { isInstalled: false }, runtime: {} },
      writable: false,
    });
  }

  Object.defineProperty(navigator, 'plugins', {
    get: () => Object.assign([], { item: () => null, namedItem: () => null, refresh: () => undefined }),
  });

  Object.defineProperty(navigator, 'languages', {
    get: () => ['de-DE', 'de', 'en-US', 'en'],
  });

  const _origPermQuery = navigator.permissions?.query?.bind(navigator.permissions);
  if (_origPermQuery) {
    Object.defineProperty(navigator.permissions, 'query', {
      value: (desc) =>
        desc?.name === 'notifications'
          ? Promise.resolve(Object.assign(Object.create(PermissionStatus.prototype), { state: 'default', onchange: null }))
          : _origPermQuery(desc),
    });
  }
`;

/**
 * Creates a browser context with stealth patches and a rotated user agent.
 * Extra options are merged in and override defaults (e.g. acceptDownloads: true).
 */
export async function newStealthContext(
  browser: Browser,
  extraOptions: Omit<BrowserContextOptions, 'userAgent' | 'viewport'> = {},
): Promise<BrowserContext> {
  const userAgent = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
  const ctx = await browser.newContext({
    userAgent,
    viewport: { width: BROWSER.VIEWPORT_WIDTH, height: BROWSER.VIEWPORT_HEIGHT },
    ignoreHTTPSErrors: false,
    ...extraOptions,
  });
  await ctx.addInitScript(STEALTH_SCRIPT);
  return ctx;
}
