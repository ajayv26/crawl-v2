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

    const flyerResult = await this._firstMatch(page, 'flyer_links', flyerCandidates, 'href');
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

  private async _firstMatch(
    page: Page,
    name: string,
    selectors: string[],
    attribute: 'href' | 'textContent',
  ): Promise<ValidatedSelector> {
    for (const selector of selectors.slice(0, 8)) {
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
