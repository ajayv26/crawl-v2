import { chromium } from 'playwright';
import type { Browser, BrowserContext } from 'playwright';
import type { ILogger } from '../core/interfaces/ILogger';
import { newStealthContext } from './stealth';


export class BrowserManager {
  private browser: Browser | null = null;

  constructor(private readonly logger: ILogger) {}

  async launch(): Promise<Browser> {
    if (this.browser) return this.browser;
    this.logger.info('[BrowserManager] Launching Chromium');
    this.browser = await chromium.launch({ headless: true });
    return this.browser;
  }

  async withContext<T>(fn: (ctx: BrowserContext) => Promise<T>): Promise<T> {
    const browser = await this.launch();
    const ctx = await newStealthContext(browser);
    try {
      return await fn(ctx);
    } finally {
      await ctx.close();
    }
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
      this.logger.info('[BrowserManager] Browser closed');
    }
  }

}
