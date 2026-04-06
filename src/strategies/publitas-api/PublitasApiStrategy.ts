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

interface PublitasPublication {
  readonly slug: string;
  readonly title?: string;
  readonly pdf_download_url?: string;
  readonly public_url?: string;
  readonly publication_date?: string;
}

export class PublitasApiStrategy implements IExtractionStrategy {
  readonly type = 'publitas-api' as const;

  constructor(
    private readonly retryEngine: RetryEngine,
    private readonly logger: ILogger,
  ) {}

  async extract(config: RetailerConfig, ctx: CrawlContext): Promise<ExtractionResult> {
    const allAssets: RawAsset[] = [];
    const apiEndpoint = config.extraction.api_endpoint;

    if (!apiEndpoint) {
      throw new Error(
        `[PublitasApiStrategy] api_endpoint is required for retailer ${config.retailer_id}`,
      );
    }

    for (const [regionCode] of Object.entries(config.regions)) {
      if (ctx.regionFilter && regionCode !== ctx.regionFilter) continue;

      this.logger.info(`[PublitasApiStrategy] Crawling ${config.retailer_id} / ${regionCode}`);

      try {
        const publications = await this.retryEngine.execute(
          async () => {
            const res = await axios.get<PublitasPublication[]>(apiEndpoint, {
              timeout: config.extraction.timeout_ms ?? 10_000,
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
              },
            });
            if (!Array.isArray(res.data)) {
              throw new Error(`Expected array from Publitas API, got ${typeof res.data}`);
            }
            return res.data;
          },
          { maxAttempts: config.extraction.retry_attempts ?? 3 },
          `PublitasApiStrategy/${regionCode}`,
        );

        this.logger.info(
          `[PublitasApiStrategy] ${config.retailer_id}/${regionCode}: ${publications.length} publications found`,
        );

        const settled = await Promise.allSettled(
          publications.map(pub => this.toAsset(pub, regionCode)),
        );

        let regionSuccess = 0;
        for (const result of settled) {
          if (result.status === 'fulfilled') {
            allAssets.push(result.value);
            regionSuccess++;
          } else {
            const reason =
              result.reason instanceof Error ? result.reason.message : String(result.reason);
            this.logger.warn(
              `[PublitasApiStrategy] ${regionCode}: publication skipped — ${reason}`,
            );
          }
        }

        this.logger.info(
          `[PublitasApiStrategy] ${config.retailer_id}/${regionCode}: ${regionSuccess}/${publications.length} extracted`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
        this.logger.error(
          `[PublitasApiStrategy] ${config.retailer_id}/${regionCode} failed, skipping — ${msg}`,
        );
      }
    }

    return { assets: allAssets, retailerId: config.retailer_id };
  }

  private toAsset(pub: PublitasPublication, region: string): Promise<RawAsset> {
    if (!pub.slug) {
      return Promise.reject(new Error('Publication has no slug'));
    }

    if (!pub.pdf_download_url) {
      this.logger.warn(`[PublitasApiStrategy] No PDF URL for ${pub.slug}`);
    }

    return Promise.resolve({
      slug: pub.slug,
      sourceUrl: pub.public_url ?? `https://view.publitas.com/${pub.slug}`,
      region,
      pdfUrl: pub.pdf_download_url,
      title: pub.title,
      startDate: pub.publication_date,
    });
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
