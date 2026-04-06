import type { Page } from 'playwright';
import type { ILogger } from '../core/interfaces/ILogger';

export class SelectorEngine {
  constructor(private readonly logger: ILogger) {}

  async queryOne(page: Page, selectorList: string, attr: string): Promise<string | null> {
    for (const sel of this.split(selectorList)) {
      try {
        const el = await page.$(sel);
        if (!el) continue;
        const value =
          attr === 'textContent' ? await el.textContent() : await el.getAttribute(attr);
        if (value?.trim()) return value.trim();
      } catch {
        this.logger.debug(`[SelectorEngine] Selector '${sel}' failed, trying next`);
      }
    }
    return null;
  }

  async queryAll(page: Page, selectorList: string, attr: string): Promise<string[]> {
    for (const sel of this.split(selectorList)) {
      try {
        const elements = await page.$$(sel);
        if (elements.length === 0) continue;

        const values = await Promise.all(
          elements.map(el =>
            attr === 'textContent' ? el.textContent() : el.getAttribute(attr),
          ),
        );
        const filtered = values.filter((v): v is string => Boolean(v?.trim()));
        if (filtered.length > 0) return filtered.map(v => v.trim());
      } catch {
        this.logger.debug(`[SelectorEngine] Selector '${sel}' failed, trying next`);
      }
    }
    return [];
  }

  private split(selectorList: string): string[] {
    return selectorList
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
  }
}
