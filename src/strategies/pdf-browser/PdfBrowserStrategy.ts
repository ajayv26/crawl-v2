import type { Browser } from 'playwright';
import type { IExtractionStrategy } from '../../core/interfaces/IExtractionStrategy';
import type {
  CrawlContext,
  ExtractionResult,
  HealthStatus,
  RawAsset,
  RetailerConfig,
  WorkerType,
} from '../../models/types';
import type { ILogger } from '../../core/interfaces/ILogger';
import { RetryEngine } from '../../primitives/RetryEngine';
import { ScrollingNavigator } from '../../primitives/ScrollingNavigator';
import {
  type DownloadProbeResult,
  scanPageForPdfDownload,
  slugFromUrl,
} from './downloadProbe';

export class PdfBrowserStrategy implements IExtractionStrategy {
  readonly type = 'pdf-browser' as const;
  private readonly navigator: ScrollingNavigator;

  constructor(
    private readonly retryEngine: RetryEngine,
    private readonly logger: ILogger,
  ) {
    this.navigator = new ScrollingNavigator(logger);
  }

  async extract(config: RetailerConfig, ctx: CrawlContext): Promise<ExtractionResult> {
    const allAssets: RawAsset[] = [];

    for (const [regionCode, regionCfg] of Object.entries(config.regions)) {
      if (ctx.regionFilter && regionCode !== ctx.regionFilter) continue;
      this.logger.info(`[PdfBrowserStrategy] Crawling ${config.retailer_id} / ${regionCode}`);

      try {
        const flyerUrls = await ctx.browser.newContext().then(async browserCtx => {
          const page = await browserCtx.newPage();
          try {
            return await this.navigator.navigate(page, config, regionCfg.catalog_url);
          } finally {
            await browserCtx.close();
          }
        });

        const settled = await Promise.allSettled(
          flyerUrls.map(url => this.extractSingleFlyer(url, config, regionCode, ctx.browser)),
        );

        let regionSuccess = 0;
        for (const result of settled) {
          if (result.status === 'fulfilled') {
            allAssets.push(result.value);
            regionSuccess++;
          } else {
            const reason =
              result.reason instanceof Error ? result.reason.message : String(result.reason);
            this.logger.warn(`[PdfBrowserStrategy] ${regionCode}: flyer skipped - ${reason}`);
          }
        }

        this.logger.info(
          `[PdfBrowserStrategy] ${config.retailer_id}/${regionCode}: ${regionSuccess}/${flyerUrls.length} extracted`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
        this.logger.error(
          `[PdfBrowserStrategy] ${config.retailer_id}/${regionCode} failed, skipping - ${msg}`,
        );
      }
    }

    return { assets: allAssets, retailerId: config.retailer_id };
  }

  private async extractSingleFlyer(
    flyerPageUrl: string,
    config: RetailerConfig,
    region: string,
    browser: Browser,
  ): Promise<RawAsset> {
    const probe = await this.retryEngine.execute(
      () => this.probeDownloadButtonAndPdf(browser, flyerPageUrl, config),
      { maxAttempts: config.extraction.retry_attempts ?? 3 },
      `PdfBrowserStrategy/${region}/${flyerPageUrl}`,
    );

    if (!probe.hasDownloadButton) {
      throw new Error(`No visible download button on flyer page: ${flyerPageUrl}`);
    }
    if (!probe.pdfUrl) {
      throw new Error(`Download button exists but no PDF URL found: ${flyerPageUrl}`);
    }

    return {
      slug: slugFromUrl(probe.pdfUrl),
      sourceUrl: flyerPageUrl,
      region,
      pdfUrl: probe.pdfUrl,
      title: probe.title ?? undefined,
    };
  }

  private async probeDownloadButtonAndPdf(
    browser: Browser,
    flyerPageUrl: string,
    config: RetailerConfig,
  ): Promise<DownloadProbeResult> {
    const browserCtx = await browser.newContext();
    const page = await browserCtx.newPage();
    try {
      await page.goto(flyerPageUrl, {
        waitUntil: config.extraction.navigation_strategy ?? 'domcontentloaded',
        timeout: config.extraction.timeout_ms ?? 30_000,
      });

      await page.waitForTimeout(1500);
      const result = await scanPageForPdfDownload(page, flyerPageUrl);
      return result;
    } finally {
      await browserCtx.close();
    }
  }

  async detectLayoutChange(config: RetailerConfig): Promise<HealthStatus> {
    return {
      retailer_id: config.retailer_id,
      selectors_version: config.extraction.selectors_version,
      score: 1,
      failed_selectors: [],
      status: 'healthy',
      checked_at: new Date().toISOString(),
    };
  }

  outputType(_config: RetailerConfig): 'pdf' | 'images' | 'both' {
    return 'pdf';
  }

  estimatedWorkerType(): WorkerType {
    return 'lambda';
  }
}