import type { Page } from 'playwright';
import type { RetailerConfig } from '../models/types';
import type { ILogger } from '../core/interfaces/ILogger';
import { SelectorEngine } from './SelectorEngine';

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
      timeout_ms = 30_000,
      navigation_strategy = 'domcontentloaded',
      selectors,
    } = config.extraction;

    await page.goto(catalogUrl, { waitUntil: navigation_strategy, timeout: timeout_ms });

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

    const hrefs = await this.selectorEngine.queryAll(page, selectors.flyer_links, 'href');
    const unique = [...new Set(hrefs.map(h => absoluteUrl(h, catalogUrl)))];

    this.logger.info(`[ScrollingNavigator] Discovered ${unique.length} flyer URLs`);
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
