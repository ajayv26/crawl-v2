import type { Page } from 'playwright';
import type { RetailerConfig } from '../models/types';
import type { ILogger } from '../core/interfaces/ILogger';
import { SelectorEngine } from './SelectorEngine';
import { CONSENT_ACCEPT_SELECTORS } from '../discovery/signals';

function absoluteUrl(href: string, base: string): string {
  try {
    return new URL(href, base).toString();
  } catch {
    return href;
  }
}

export class ScrollingNavigator {
  private readonly selectorEngine: SelectorEngine;

  constructor(private readonly logger: ILogger) {
    this.selectorEngine = new SelectorEngine(logger);
  }

  async navigate(page: Page, config: RetailerConfig, catalogUrl: string): Promise<string[]> {
    const {
      scroll_trigger,
      scroll_cycles = 2,
      scroll_steps = 10,
      scroll_wait_ms = 1500,
      wait_for_selector,
      post_load_wait_ms,
      timeout_ms = 30_000,
      navigation_strategy = 'domcontentloaded',
      selectors,
      intercept_request_pattern,
      intercept_pdf_url_template,
    } = config.extraction;

    // Set up request interception before navigation so no requests are missed.
    const interceptedUrls: string[] = [];
    if (intercept_request_pattern && intercept_pdf_url_template) {
      const re = new RegExp(intercept_request_pattern);
      page.on('request', req => {
        // Try matching against both raw and URL-decoded form so patterns work
        // regardless of whether the ID appears in a path segment or a query param.
        const rawUrl = req.url();
        let decoded = rawUrl;
        try { decoded = decodeURIComponent(rawUrl); } catch { /* keep raw */ }

        const m = rawUrl.match(re) ?? decoded.match(re);
        if (m?.[1]) {
          const pdfUrl = intercept_pdf_url_template.replace('{1}', m[1]);
          if (!interceptedUrls.includes(pdfUrl)) {
            interceptedUrls.push(pdfUrl);
          }
        }
      });
    }

    await page.goto(catalogUrl, { waitUntil: navigation_strategy, timeout: timeout_ms });
    // After any HTTP redirect, page.url() reflects the final URL.
    // Use it as the base for resolving relative hrefs so that pages that
    // redirect (e.g. blaetterkatalog.php → /kataloge/blaetterkatalog2/)
    // produce correct absolute URLs.
    const resolvedBase = page.url();

    // Allow JS-heavy pages to hydrate before scanning.
    if (post_load_wait_ms) {
      await page.waitForTimeout(post_load_wait_ms);
    }

    // Dismiss common cookie consent banners so link discovery isn't blocked.
    // Uses the shared selector list from signals.ts — edit there to cover new CMPs.
    await page
      .evaluate((sels: readonly string[]) => {
        for (const sel of sels) {
          const el = document.querySelector<HTMLElement>(sel);
          if (el && (el as HTMLElement).offsetParent !== null) { el.click(); return; }
        }
      }, CONSENT_ACCEPT_SELECTORS as string[])
      .catch(() => undefined);

    if (wait_for_selector) {
      await page.waitForSelector(wait_for_selector, { timeout: timeout_ms }).catch(() => {
        this.logger.warn(
          `[ScrollingNavigator] wait_for_selector '${wait_for_selector}' timed out`,
        );
      });
    }

    if (scroll_trigger) {
      await this.triggerLazyLoad(page, scroll_cycles, scroll_steps, scroll_wait_ms);
    }

    // If using request interception, skip selector-based discovery and return
    // intercepted URLs directly — the DOM won't have the catalog links.
    if (intercept_request_pattern && intercept_pdf_url_template) {
      if (interceptedUrls.length === 0) {
        this.logger.warn(
          `[ScrollingNavigator] 0 URLs captured from requests on ${catalogUrl} — ` +
          `pattern '${intercept_request_pattern}' matched nothing.`,
        );
      } else {
        this.logger.info(
          `[ScrollingNavigator] Intercepted ${interceptedUrls.length} flyer URLs from network requests`,
        );
      }
      return interceptedUrls;
    }

    const hrefs = await this.selectorEngine.queryAll(page, selectors.flyer_links, 'href');

    const seen = new Set<string>();
    const unique: string[] = [];
    for (const href of hrefs) {
      const abs = absoluteUrl(href, resolvedBase);

      // Reject non-navigable protocols (mailto:, tel:, javascript:, …)
      let parsed: URL;
      try {
        parsed = new URL(abs);
      } catch {
        continue;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;

      // Deduplicate by stripping known pagination-only params (page=, p=, offset=…).
      // Do NOT strip all query params — meaningful params like ?catalogName=X or
      // ?catalog=Y identify different catalogs and must be preserved.
      const canonical = new URL(abs);
      canonical.hash = '';
      for (const paginationParam of ['page', 'p', 'offset', 'limit', 'sort', 'from', 'start']) {
        canonical.searchParams.delete(paginationParam);
      }
      const key = canonical.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      // Push the original URL (with all params intact) so the crawler can navigate correctly.
      unique.push(abs);
    }

    if (unique.length === 0) {
      this.logger.warn(
        `[ScrollingNavigator] 0 flyer URLs found on ${catalogUrl} — ` +
        `selector '${selectors.flyer_links}' matched nothing. ` +
        `Page may have no brochures, or the selector needs updating.`,
      );
    } else {
      this.logger.info(`[ScrollingNavigator] Discovered ${unique.length} flyer URLs`);
    }
    return unique;
  }

  private async triggerLazyLoad(
    page: Page,
    cycles: number,
    steps: number,
    totalWaitMs: number,
  ): Promise<void> {
    const stepWaitMs = Math.round(totalWaitMs / steps);
    for (let c = 0; c < cycles; c++) {
      for (let s = 0; s < steps; s++) {
        await page.evaluate(() => window.scrollBy(0, window.innerHeight));
        await page.waitForTimeout(stepWaitMs);
      }
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  }
}
