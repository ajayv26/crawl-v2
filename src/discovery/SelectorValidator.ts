/**
 * Strategy Auto-Discovery — Selector Validator
 *
 * Tests CSS selector candidates against the live page.
 * For each field (flyer_links, title, date_start, date_end), tries candidates
 * in priority order and returns the first one that has ≥1 match.
 *
 * Results feed directly into the generated YAML selectors block.
 */

import type { Page } from 'playwright';
import type { ValidatedSelector } from './discoveryTypes';
import {
  TITLE_SELECTORS,
  DATE_SELECTORS,
  FLYER_LINK_SELECTORS,
  PDF_DIRECT_SELECTORS,
} from './signals';

export class SelectorValidator {
  /**
   * @param page            Active Playwright page (already loaded)
   * @param detectedFlyer   Best flyer-link selector from DomAnalyzer (tried first)
   */
  async validate(page: Page, detectedFlyer?: string): Promise<ValidatedSelector[]> {
    const results: ValidatedSelector[] = [];

    // 1. Flyer links — detected selector takes priority
    const flyerCandidates = detectedFlyer
      ? [detectedFlyer, ...FLYER_LINK_SELECTORS.filter((s) => s !== detectedFlyer)]
      : FLYER_LINK_SELECTORS;

    let flyerResult = await this._firstMatch(page, 'flyer_links', flyerCandidates, 'href');

    // Fallback: generic link clustering when every predefined selector misses.
    // Clusters same-origin <a href> by first path segment and generates a selector
    // from the most-repeated group that looks like a catalog listing.
    if (!flyerResult.passed) {
      const clustered = await this._clusterFlyerLinks(page);
      if (clustered) flyerResult = clustered;
    }

    results.push(flyerResult);

    // 2. Direct PDF links — only shown if flyer links not found
    if (!flyerResult.passed) {
      const pdfResult = await this._firstMatch(page, 'pdf_direct', PDF_DIRECT_SELECTORS, 'href');
      results.push(pdfResult);
    }

    // 3. Title
    results.push(await this._firstMatch(page, 'title', TITLE_SELECTORS, 'textContent'));

    // 4. Date fields
    for (const [fieldName, candidates] of Object.entries(DATE_SELECTORS)) {
      results.push(await this._firstMatch(page, fieldName, candidates, 'textContent'));
    }

    return results;
  }

  /**
   * Generic link clustering fallback.
   *
   * Algorithm:
   *   1. Collect all same-origin <a href> pathnames on the page.
   *   2. Group by first path segment (e.g. "/prospekte", "/flyers").
   *   3. Score each group: count × keyword-bonus (catalog/flyer/etc.) × depth-bonus (≥2 segments).
   *   4. Pick the highest-scored group with ≥ 3 unique paths.
   *   5. Validate the generated selector actually matches before returning.
   *
   * This is entirely data-driven — no retailer names, no hardcoded brand patterns.
   */
  private async _clusterFlyerLinks(page: Page): Promise<ValidatedSelector | undefined> {
    const VIEWER_KEYWORDS =
      /prospekt|catalog|flyer|brochure|leaflet|folder|folheto|angebote|tilbud|kampanj|aktie|aktion|gazetka|letaki|publication|offer|circular|weekly/i;
    const MIN_GROUP_SIZE = 3;

    try {
      const pageUrl = page.url();
      const pageOrigin = new URL(pageUrl).origin;

      const pathnames = await page
        .$$eval(
          'a[href]',
          (els, origin) =>
            (els as HTMLAnchorElement[])
              .map((el) => el.href)
              .filter((h) => h.startsWith(origin) && h !== origin)
              .map((h) => {
                try {
                  return new URL(h).pathname;
                } catch {
                  return null;
                }
              })
              .filter((p): p is string => p !== null && p !== '/'),
          pageOrigin,
        )
        .catch(() => [] as string[]);

      if (pathnames.length === 0) return undefined;

      // Group by the first non-empty path segment
      const groups = new Map<string, Set<string>>();
      for (const pathname of pathnames) {
        const parts = pathname.split('/').filter(Boolean);
        if (parts.length === 0) continue;
        const key = '/' + parts[0];
        if (!groups.has(key)) groups.set(key, new Set());
        groups.get(key)!.add(pathname);
      }

      // Score and pick
      let best: { prefix: string; count: number } | undefined;
      let bestScore = 0;

      for (const [prefix, pathSet] of groups) {
        if (pathSet.size < MIN_GROUP_SIZE) continue;
        const keywordBonus = VIEWER_KEYWORDS.test(prefix) ? 3 : 1;
        // Depth bonus: groups where every path has ≥ 2 segments are more likely
        // to be catalog detail pages (not just top-level category listings).
        const deepPaths = [...pathSet].filter((p) => p.split('/').filter(Boolean).length >= 2).length;
        const depthBonus = deepPaths >= MIN_GROUP_SIZE ? 2 : 1;
        const score = pathSet.size * keywordBonus * depthBonus;
        if (score > bestScore) {
          bestScore = score;
          best = { prefix, count: pathSet.size };
        }
      }

      if (!best) return undefined;

      // Build a selector and confirm it matches live
      const selector = `a[href*="${best.prefix}/"]`;
      const matchCount = await page.$$eval(selector, (els) => els.length).catch(() => 0);
      if (matchCount < MIN_GROUP_SIZE) return undefined;

      const sample = await page
        .$eval(selector, (el) => (el as HTMLAnchorElement).href)
        .catch(() => undefined);

      return { name: 'flyer_links', selector, matchCount, passed: true, sample };
    } catch {
      return undefined;
    }
  }

  private async _firstMatch(
    page: Page,
    name: string,
    selectors: string[],
    attribute: 'href' | 'textContent',
  ): Promise<ValidatedSelector> {
    for (const selector of selectors) {
      const result = await this._test(page, name, selector, attribute);
      if (result.passed) return result;
    }
    return { name, selector: selectors[0] ?? '', matchCount: 0, passed: false };
  }

  private async _test(
    page: Page,
    name: string,
    selector: string,
    attribute: 'href' | 'textContent',
  ): Promise<ValidatedSelector> {
    try {
      const elements = await page.$$(selector);
      if (elements.length === 0) return { name, selector, matchCount: 0, passed: false };

      let sample: string | undefined;
      const first = elements[0];

      if (attribute === 'href') {
        sample = (await first.getAttribute('href').catch(() => null)) ?? undefined;
      } else {
        const raw = await first.textContent().catch(() => null);
        sample = raw?.trim().slice(0, 100) ?? undefined;
      }

      return { name, selector, matchCount: elements.length, passed: true, sample };
    } catch {
      return { name, selector, matchCount: 0, passed: false };
    }
  }
}
