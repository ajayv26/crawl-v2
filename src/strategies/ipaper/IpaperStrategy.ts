import type { Browser } from 'playwright';
import type { IExtractionStrategy } from '../../core/interfaces/IExtractionStrategy';
import type {
  RetailerConfig,
  RegionConfig,
  ExtractionResult,
  HealthStatus,
  RawAsset,
  CrawlContext,
  WorkerType,
} from '../../models/types';
import type { ILogger } from '../../core/interfaces/ILogger';
import { RetryEngine } from '../../primitives/RetryEngine';
import { ScrollingNavigator } from '../../primitives/ScrollingNavigator';

interface MagazineInfo {
  readonly magazineUrl: string;
  readonly title: string | null;
}

export class IpaperStrategy implements IExtractionStrategy {
  readonly type = 'image-api' as const;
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

      // magazine_host can be set per-region (preferred) or at extraction level (fallback)
      const magazineHost = regionCfg.magazine_host ?? config.extraction.magazine_host;
      if (!magazineHost) {
        this.logger.warn(
          `[IpaperStrategy] Skipping ${regionCode} — magazine_host not configured`,
        );
        continue;
      }

      this.logger.info(`[IpaperStrategy] Crawling ${config.retailer_id} / ${regionCode}`);

      try {
        const flyerDetailUrls = await ctx.browser.newContext().then(async browserCtx => {
          const page = await browserCtx.newPage();
          try {
            return await this.extractCatalogUrls(page, config, regionCfg);
          } finally {
            await browserCtx.close();
          }
        });

        const settled = await Promise.allSettled(
          flyerDetailUrls.map(detailUrl =>
            this.extractFlyer(detailUrl, config, regionCode, magazineHost, ctx.browser),
          ),
        );

        let regionSuccess = 0;
        for (const result of settled) {
          if (result.status === 'fulfilled') {
            allAssets.push(result.value);
            regionSuccess++;
          } else {
            const reason =
              result.reason instanceof Error ? result.reason.message : String(result.reason);
            this.logger.warn(`[IpaperStrategy] ${regionCode}: flyer skipped — ${reason}`);
          }
        }

        this.logger.info(
          `[IpaperStrategy] ${config.retailer_id}/${regionCode}: ${regionSuccess}/${flyerDetailUrls.length} extracted`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
        this.logger.error(
          `[IpaperStrategy] ${config.retailer_id}/${regionCode} failed, skipping — ${msg}`,
        );
      }
    }

    return { assets: allAssets, retailerId: config.retailer_id };
  }

  /**
   * Extracts flyer detail page URLs from the catalog listing page.
   *
   * Next.js/Magnolia sites embed all page data in __NEXT_DATA__ before React
   * hydrates, so CSS selectors on domcontentloaded return nothing. We read
   * __NEXT_DATA__ first and fall back to the CSS selector after networkidle.
   *
   * The path prefix is taken from regionCfg.flyer_path_prefix if set, otherwise
   * derived by parsing the href*='' value from the extraction selector.
   */
  private async extractCatalogUrls(
    page: import('playwright').Page,
    config: RetailerConfig,
    regionCfg: RegionConfig,
  ): Promise<string[]> {
    const catalogUrl = regionCfg.catalog_url;
    await page.goto(catalogUrl, {
      waitUntil: config.extraction.navigation_strategy ?? 'domcontentloaded',
      timeout: config.extraction.timeout_ms ?? 30_000,
    });

    // Determine path prefix: explicit region override > parsed from CSS selector
    const flyerSelector = config.extraction.selectors.flyer_links;
    const prefix =
      regionCfg.flyer_path_prefix ??
      flyerSelector.match(/href\*=['"]([^'"]+)['"]/)?.[1] ??
      '';

    const nextDataUrls = await page.evaluate(
      (p: string) => {
        const el = document.getElementById('__NEXT_DATA__');
        if (!el || !p) return [];
        const paths: string[] = [];
        function walk(obj: unknown): void {
          if (obj === null || obj === undefined) return;
          if (typeof obj === 'string') {
            if (obj.startsWith(p) && obj.length > p.length) paths.push(obj);
            return;
          }
          if (Array.isArray(obj)) { obj.forEach(walk); return; }
          if (typeof obj === 'object') Object.values(obj as object).forEach(walk);
        }
        try { walk(JSON.parse(el.textContent ?? '{}')); } catch { /* ignore */ }
        return [...new Set(paths)];
      },
      prefix,
    );

    if (nextDataUrls.length > 0) {
      const absolute = nextDataUrls.map(p => new URL(p, catalogUrl).toString());
      this.logger.info(
        `[IpaperStrategy] Discovered ${absolute.length} flyer URLs (from __NEXT_DATA__)`,
      );
      return absolute;
    }

    // Fallback: wait for hydration and use CSS selector
    this.logger.debug(
      '[IpaperStrategy] __NEXT_DATA__ empty, falling back to CSS selector after networkidle',
    );
    return this.navigator.navigate(page, config, catalogUrl);
  }

  private async extractFlyer(
    detailUrl: string,
    config: RetailerConfig,
    region: string,
    magazineHost: string,
    browser: Browser,
  ): Promise<RawAsset> {
    const info = await this.retryEngine.execute(
      () => this.extractMagazineInfo(detailUrl, config, magazineHost, browser),
      { maxAttempts: config.extraction.retry_attempts ?? 3 },
      `IpaperStrategy/detail/${detailUrl}`,
    );

    const magazineUrlParsed = new URL(info.magazineUrl);
    const magazinePath = magazineUrlParsed.pathname.replace(/\/?$/, '/');
    const ipapercmsBase = `${magazineUrlParsed.origin}${magazinePath}`;

    const pageCount = await this.getPageCount(info.magazineUrl, config, browser);
    if (pageCount === 0) {
      throw new Error(`Could not determine page count for ${info.magazineUrl}`);
    }

    const imageUrls = Array.from(
      { length: pageCount },
      (_, i) => `${ipapercmsBase}Image.ashx?PageNumber=${i + 1}&ImageType=Normal`,
    );

    const slug = magazinePath.split('/').filter(Boolean).pop() ?? 'unknown';
    this.logger.info(`[IpaperStrategy] ${slug} (${region}): ${pageCount} pages`);

    return {
      slug,
      sourceUrl: detailUrl,
      region,
      imageUrls,
      title: info.title ?? undefined,
    };
  }

  private async extractMagazineInfo(
    detailUrl: string,
    config: RetailerConfig,
    magazineHost: string,
    browser: Browser,
  ): Promise<MagazineInfo> {
    const browserCtx = await browser.newContext();
    const page = await browserCtx.newPage();
    try {
      await page.goto(detailUrl, {
        waitUntil: config.extraction.navigation_strategy ?? 'domcontentloaded',
        timeout: config.extraction.timeout_ms ?? 30_000,
      });

      const result = await page.evaluate((host: string) => {
        const escaped = host.replace(/\./g, '\\.');
        const urlPattern = new RegExp('https://' + escaped + '/[^"\'\\s,]+', 'i');

        // Pass 1: structured JSON script tags (e.g. Next.js / Magnolia embeds)
        for (const el of Array.from(
          document.querySelectorAll('script[type="application/json"]'),
        )) {
          const text = el.textContent ?? '';
          const urlMatch = text.match(urlPattern);
          if (!urlMatch) continue;

          const magazineUrl = urlMatch[0].replace(/['"\\]\s*$/, '');
          const titleMatch = text.match(
            /"(?:pageTitle|alternateHeadline|headline|name)"\s*:\s*"([^"]+)"/i,
          );
          return { magazineUrl, title: titleMatch?.[1] ?? null };
        }

        // Pass 2: plain <script> tags — iPaper classic embeds staticSettings / config
        // as regular JS variables, not typed JSON blobs.
        for (const el of Array.from(document.querySelectorAll('script:not([src])'))) {
          const text = el.textContent ?? '';
          if (!text.includes(host)) continue;
          const urlMatch = text.match(urlPattern);
          if (!urlMatch) continue;

          const magazineUrl = urlMatch[0].replace(/['"\\]\s*$/, '');
          const titleMatch = text.match(
            /"(?:pageTitle|alternateHeadline|headline|name|title)"\s*:\s*"([^"]+)"/i,
          );
          return { magazineUrl, title: titleMatch?.[1] ?? null };
        }

        return null;
      }, magazineHost);

      if (result) {
        return result;
      }

      // Pass 3: the detail page IS the iPaper viewer (e.g. Continente, where the
      // catalog links point directly to folhetos.continente.pt/…). In this case
      // the detailUrl itself is the magazine URL — no intermediate page to parse.
      try {
        const detailHostname = new URL(detailUrl).hostname;
        if (detailHostname === magazineHost || detailHostname.endsWith('.' + magazineHost)) {
          const titleFromPage = await page.evaluate(() =>
            (document.querySelector('h1, [class*="title"], title') as HTMLElement | null)
              ?.textContent
              ?.trim() ?? null,
          );
          return { magazineUrl: detailUrl, title: titleFromPage };
        }
      } catch {
        // URL parse failure — fall through to the hard error below
      }

      throw new Error(`Magazine URL (host: ${magazineHost}) not found on ${detailUrl}`);
    } finally {
      await browserCtx.close();
    }
  }

  private async getPageCount(
    magazineUrl: string,
    config: RetailerConfig,
    browser: Browser,
  ): Promise<number> {
    const browserCtx = await browser.newContext();
    const page = await browserCtx.newPage();
    try {
      await page.goto(magazineUrl, {
        waitUntil: 'domcontentloaded',
        timeout: config.extraction.timeout_ms ?? 30_000,
      });
      await page.waitForTimeout(2500);

      return await page.evaluate((): number => {
        const w = window as unknown as Record<string, unknown>;

        // Pattern 1: iPaper staticSettings — pages is an array [1, 2, ..., N]
        const ss = w['staticSettings'] as Record<string, unknown> | undefined;
        if (Array.isArray(ss?.pages) && (ss.pages as unknown[]).length > 0)
          return (ss.pages as unknown[]).length;

        // Pattern 2: Redux / iPaper v3+ global state object
        const state = w['__INITIAL_STATE__'] as
          | Record<string, Record<string, unknown>>
          | undefined;
        if (typeof state?.paper?.pageCount === 'number') return state.paper.pageCount as number;
        if (typeof state?.paper?.NumberOfPages === 'number')
          return state.paper.NumberOfPages as number;

        // Pattern 3: flat global added by some iPaper builds
        if (typeof w['iPaperPageCount'] === 'number') return w['iPaperPageCount'] as number;

        // Pattern 4: scan all script tags for a page count property
        for (const el of Array.from(document.querySelectorAll('script'))) {
          const m = (el.textContent ?? '').match(
            /"(?:NumberOfPages|pageCount|numPages|totalPages)"\s*:\s*(\d+)/i,
          );
          if (m) return parseInt(m[1], 10);
        }

        // Pattern 5: count rendered page thumbnails in the viewer DOM
        const thumbs = document.querySelectorAll(
          '[class*="thumbnail"][data-page], [data-page-number], [class*="pageItem"]',
        );
        if (thumbs.length > 1) return thumbs.length;

        return 0;
      });
    } finally {
      await browserCtx.close();
    }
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
    return 'images';
  }

  estimatedWorkerType(): WorkerType {
    return 'ecs';
  }
}
