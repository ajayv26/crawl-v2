import axios from 'axios';
import type { IExtractionStrategy } from '../../core/interfaces/IExtractionStrategy';
import type {
  RetailerConfig,
  ExtractionResult,
  HealthStatus,
  RawAsset,
  CrawlContext,
  WorkerType,
} from '../../models/types';
import type { ILogger } from '../../core/interfaces/ILogger';
import { RetryEngine } from '../../primitives/RetryEngine';
import { ScrollingNavigator } from '../../primitives/ScrollingNavigator';

interface LeafletsApiFlyer {
  pdfUrl?: string;
  title?: string;
  startDate?: string;
  endDate?: string;
}

interface LeafletsApiResponse {
  flyer?: LeafletsApiFlyer;
}

export class PdfApiStrategy implements IExtractionStrategy {
  readonly type = 'pdf-api' as const;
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
      this.logger.info(`[PdfApiStrategy] Crawling ${config.retailer_id} / ${regionCode}`);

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
          flyerUrls.map(url => this.extractSingleFlyer(url, config, regionCode)),
        );

        let regionSuccess = 0;
        for (const result of settled) {
          if (result.status === 'fulfilled') {
            allAssets.push(result.value);
            regionSuccess++;
          } else {
            const reason =
              result.reason instanceof Error ? result.reason.message : String(result.reason);
            this.logger.warn(`[PdfApiStrategy] ${regionCode}: flyer skipped — ${reason}`);
          }
        }

        this.logger.info(
          `[PdfApiStrategy] ${config.retailer_id}/${regionCode}: ${regionSuccess}/${flyerUrls.length} extracted`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
        this.logger.error(
          `[PdfApiStrategy] ${config.retailer_id}/${regionCode} failed, skipping — ${msg}`,
        );
      }
    }

    return { assets: allAssets, retailerId: config.retailer_id };
  }

  private async extractSingleFlyer(
    url: string,
    config: RetailerConfig,
    region: string,
  ): Promise<RawAsset> {
    const slug = this.extractSlugFromUrl(url);
    if (!slug) throw new Error(`Cannot extract slug from URL: ${url}`);

    const apiEndpoint = config.extraction.api_endpoint;
    if (!apiEndpoint) throw new Error('api_endpoint is required for pdf-api strategy');

    const data = await this.retryEngine.execute(
      async () => {
        const res = await axios.get<LeafletsApiResponse>(apiEndpoint, {
          params: { flyer_identifier: slug, region_id: 0 },
          timeout: config.extraction.timeout_ms ?? 10_000,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          },
        });
        return res.data;
      },
      { maxAttempts: config.extraction.retry_attempts ?? 3 },
      `PdfApiStrategy/${region}/${slug}`,
    );

    if (!data.flyer?.pdfUrl) {
      throw new Error(`API returned no pdfUrl for slug: ${slug}`);
    }

    return {
      slug,
      sourceUrl: url,
      region,
      pdfUrl: data.flyer.pdfUrl,
      title: data.flyer.title,
      startDate: data.flyer.startDate,
      endDate: data.flyer.endDate,
    };
  }

  /**
   * Slug extraction for Lidl URL variants across all regions.
   *
   * Patterns (priority order):
   *   1. /l/prospekte/{slug}/ar/         — Germany direct
   *   2. /l/{lang}/{category}/{slug}/ar/ — Regional with language prefix
   *   3. /l/{category}/{slug}/ar/        — Category-only (e.g. France)
   */
  private extractSlugFromUrl(url: string): string | null {
    let match = url.match(/\/l\/prospekte\/([^/]+?)(?:\/ar\/|\/|$)/);
    if (match?.[1]) return match[1];

    match = url.match(
      /\/l\/[a-z]{2}\/(?:cataloage|catalogues|prospekte|prospekt|flugblatt|akcni-letak|letak|tilbudsavis|mainoslehti|tarjouslehdet|online-leaflets|leaflets?|volantini|gazetki|folhetos|folletos|szorolap|ujsag)\/([^/]+?)(?:\/ar\/|\/|$)/,
    );
    if (match?.[1]) return match[1];

    match = url.match(/\/l\/(?:[^/]+?)\/([^/]+?)(?:\/ar\/|\/|$)/);
    if (match?.[1] && match[1].length > 2 && !/^[a-z]{2}$/.test(match[1])) {
      return match[1];
    }

    return null;
  }

  async detectLayoutChange(config: RetailerConfig): Promise<HealthStatus> {
    return {
      retailer_id: config.retailer_id,
      selectors_version: config.extraction.selectors_version,
      score: 1.0,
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
