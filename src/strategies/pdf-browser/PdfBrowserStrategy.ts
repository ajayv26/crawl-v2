import axios from 'axios';
import type { Browser, Frame, Page } from 'playwright';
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
import { newStealthContext } from '../../primitives/stealth';
import { CONSENT_ACCEPT_SELECTORS } from '../../discovery/signals';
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
        // single_flyer: catalog_url is itself the viewer — skip link discovery.
        // Playwright follows any HTTP redirect, so a stable redirect URL (e.g.
        // services.publitas.com/rewe/publications?wwident=…) resolves to the
        // current viewer week-over-week without any URL changes in the YAML.
        const flyerUrls = regionCfg.single_flyer
          ? [regionCfg.catalog_url]
          : await newStealthContext(ctx.browser).then(async browserCtx => {
              const page = await browserCtx.newPage();
              try {
                return await this.navigator.navigate(page, config, regionCfg.catalog_url);
              } finally {
                await browserCtx.close();
              }
            });

        if (flyerUrls.length === 0) {
          this.logger.warn(
            `[PdfBrowserStrategy] ${config.retailer_id}/${regionCode}: ` +
            `no flyer pages found — nothing to extract.`,
          );
          continue;
        }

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

        if (regionSuccess === 0) {
          this.logger.warn(
            `[PdfBrowserStrategy] ${config.retailer_id}/${regionCode}: ` +
            `found ${flyerUrls.length} flyer page(s) but extracted 0 PDFs.`,
          );
        } else {
          this.logger.info(
            `[PdfBrowserStrategy] ${config.retailer_id}/${regionCode}: ${regionSuccess}/${flyerUrls.length} extracted`,
          );
        }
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
    // If the discovered URL is already a direct PDF, skip viewer probing entirely.
    // page.goto() on a .pdf URL throws "Download is starting" because Playwright
    // intercepts the browser download event instead of navigating.
    if (/\.pdf([?#].*)?$/i.test(flyerPageUrl)) {
      return {
        slug: slugFromUrl(flyerPageUrl),
        sourceUrl: flyerPageUrl,
        region,
        pdfUrl: flyerPageUrl,
        title: undefined,
      };
    }

    // If the URL matches direct_download_pattern, use Axios (not Playwright) to
    // follow redirects and resolve the final PDF URL. Useful for API download
    // endpoints (e.g. Tjek squid-api) that redirect to a signed CDN PDF rather
    // than returning the file directly.
    const directPattern = config.extraction.direct_download_pattern;
    if (directPattern && new RegExp(directPattern).test(flyerPageUrl)) {
      const finalUrl = await this.retryEngine.execute(
        async () => {
          const res = await axios.get<unknown>(flyerPageUrl, {
            maxRedirects: 10,
            timeout: config.extraction.timeout_ms ?? 30_000,
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            },
          });
          // If the response itself is the PDF, use the final response URL.
          // If it's JSON with a pdf_url field, use that.
          const data = res.data as Record<string, unknown> | null;
          const jsonPdfUrl =
            typeof data === 'object' && data !== null
              ? (data['pdf_url'] ?? data['pdfUrl'] ?? data['url'])
              : undefined;
          return typeof jsonPdfUrl === 'string' ? jsonPdfUrl : (res.request as { res?: { responseUrl?: string } } | undefined)?.res?.responseUrl ?? flyerPageUrl;
        },
        { maxAttempts: config.extraction.retry_attempts ?? 3 },
        `PdfBrowserStrategy/direct-download/${region}/${flyerPageUrl}`,
      );
      return {
        slug: slugFromUrl(flyerPageUrl),
        sourceUrl: flyerPageUrl,
        region,
        pdfUrl: finalUrl,
        title: undefined,
      };
    }

    const probe = await this.retryEngine.execute(
      () => this.probeDownloadButtonAndPdf(browser, flyerPageUrl, config),
      { maxAttempts: config.extraction.retry_attempts ?? 3 },
      `PdfBrowserStrategy/${region}/${flyerPageUrl}`,
    );

    // If a PDF URL was found (via keyword button OR generic fallback link scan),
    // use it directly. Only fall back when there is truly no PDF indicator at all.
    if (probe.pdfUrl) {
      return {
        slug: slugFromUrl(flyerPageUrl),
        sourceUrl: flyerPageUrl,
        region,
        pdfUrl: probe.pdfUrl,
        title: probe.title ?? undefined,
      };
    }

    if (!probe.hasDownloadButton) {
      const fallbackAsset = await this.tryExtractImagesFromSpreads(
        browser,
        flyerPageUrl,
        config,
        region,
      );
      if (fallbackAsset) {
        return fallbackAsset;
      }
      throw new Error(`No visible download button on flyer page: ${flyerPageUrl}`);
    }

    throw new Error(`Download button exists but no PDF URL found: ${flyerPageUrl}`);
  }

  private async probeDownloadButtonAndPdf(
    browser: Browser,
    flyerPageUrl: string,
    config: RetailerConfig,
  ): Promise<DownloadProbeResult> {
    const browserCtx = await newStealthContext(browser, { acceptDownloads: true });
    const page = await browserCtx.newPage();
    try {
      await page.goto(flyerPageUrl, {
        waitUntil: config.extraction.navigation_strategy ?? 'domcontentloaded',
        timeout: config.extraction.timeout_ms ?? 30_000,
      });

      // Dismiss common cookie consent banners before scanning.
      // Uses the shared selector list from signals.ts — edit there to cover new CMPs.
      await page
        .evaluate((sels: readonly string[]) => {
          for (const sel of sels) {
            const el = document.querySelector<HTMLElement>(sel);
            if (el && (el as HTMLElement).offsetParent !== null) { el.click(); return; }
          }
        }, CONSENT_ACCEPT_SELECTORS as string[])
        .catch(() => undefined);

      // If a wait_for_selector is configured, wait for it before scanning.
      // Useful for JS-heavy viewers (e.g. Publitas) where the download button
      // is injected by the viewer script after initial page load.
      if (config.extraction.wait_for_selector) {
        await page
          .waitForSelector(config.extraction.wait_for_selector, {
            timeout: Math.min(config.extraction.timeout_ms ?? 30_000, 15_000),
          })
          .catch(() => undefined); // best-effort — scan anyway if it times out
      } else {
        // Use post_load_wait_ms when set, otherwise a short default.
        await page.waitForTimeout(config.extraction.post_load_wait_ms ?? 1500);
      }

      // Use page.url() (post-redirect) so relative PDF hrefs resolve correctly
      // when the viewer URL differs from flyerPageUrl (e.g. blaetterkatalog.php
      // redirects to /kataloge/blaetterkatalog2/).
      const result = await scanPageForPdfDownload(page, page.url());

      // Static scan found a direct PDF link — done.
      if (result.pdfUrl) return result;

      // Download button exists but URL is dynamic (e.g. iPaper signed CloudFront PDF).
      // Click the button and intercept the download event to capture the URL.
      if (result.hasDownloadButton) {
        const intercepted = await this.interceptDownloadClick(page);
        if (intercepted) {
          return { ...result, pdfUrl: intercepted };
        }
      }

      const frameResult = await this.probeEmbeddedFrames(page);
      if (frameResult?.pdfUrl) {
        return frameResult;
      }

      // Some retailers open the brochure viewer in a popup/new window before
      // exposing the actual download button (e.g. Action). Follow that flow.
      const popupResult = await this.probePopupFlow(page, config);
      if (popupResult?.pdfUrl) {
        return popupResult;
      }

      // Last resort: retailer-specific download button override selector.
      // Useful for viewers that use <div> elements instead of <a>/<button>
      // (e.g. the Ostermann pageflip viewer with <div id="b-download">).
      const customSel = config.extraction.download_button_selector;
      if (customSel && !result.pdfUrl) {
        const customIntercepted = await this.interceptClickBySelectorAndCapture(
          page,
          customSel,
          flyerPageUrl,
        );
        if (customIntercepted) {
          return { ...result, hasDownloadButton: true, pdfUrl: customIntercepted };
        }
      }

      return result;
    } finally {
      await browserCtx.close();
    }
  }

  private async probePopupFlow(
    page: Page,
    config: RetailerConfig,
  ): Promise<DownloadProbeResult | null> {
    const popupPromise = page.waitForEvent('popup', { timeout: 6_000 }).catch(() => null);
    const clicked = await this.clickLikelyBrochureControl(page);

    const popup = await popupPromise;
    if (popup) {
      try {
        await popup.waitForLoadState(config.extraction.navigation_strategy ?? 'domcontentloaded', {
          timeout: config.extraction.timeout_ms ?? 30_000,
        });
      } catch {
        // Best effort: continue probing if load-state wait times out.
      }

      await popup.waitForTimeout(config.extraction.post_load_wait_ms ?? 1200);
      const popupProbe = await scanPageForPdfDownload(popup, popup.url());
      if (popupProbe.pdfUrl) return popupProbe;

      if (popupProbe.hasDownloadButton) {
        const intercepted = await this.interceptDownloadClick(popup);
        if (intercepted) {
          return { ...popupProbe, pdfUrl: intercepted };
        }
      }
      return popupProbe;
    }

    // Fallback: the click may have navigated in the same tab rather than opening
    // a popup. Re-scan current page if a brochure control was clicked.
    if (!clicked) return null;
    await page.waitForTimeout(config.extraction.post_load_wait_ms ?? 1200);

    const inPageProbe = await scanPageForPdfDownload(page, page.url());
    if (inPageProbe.pdfUrl) return inPageProbe;

    if (inPageProbe.hasDownloadButton) {
      const intercepted = await this.interceptDownloadClick(page);
      if (intercepted) {
        return { ...inPageProbe, pdfUrl: intercepted };
      }
    }
    return inPageProbe;
  }

  private async clickLikelyBrochureControl(page: Page): Promise<boolean> {
    return page
      .evaluate(() => {
        const textRe =
          /(prospekt|prospectus|brochure|leaflet|catalog|katalog|anzeigen|ansehen|bl[aä]ttern|view|open)/i;
        const hrefRe = /(prospekt|brochure|leaflet|catalog|katalog)/i;

        const controls = Array.from(
          document.querySelectorAll<HTMLElement>('a, button, [role="button"]'),
        );

        for (const el of controls) {
          const text = [
            el.textContent ?? '',
            el.getAttribute('aria-label') ?? '',
            el.getAttribute('title') ?? '',
          ]
            .join(' ')
            .trim();

          const href = el.getAttribute('href') ?? '';
          if (!textRe.test(text) && !hrefRe.test(href)) continue;

          el.click();
          el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          return true;
        }

        return false;
      })
      .catch(() => false);
  }

  private async probeEmbeddedFrames(page: Page): Promise<DownloadProbeResult | null> {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      const frameUrl = frame.url();
      if (!/^https?:/i.test(frameUrl)) continue;

      // Turnpages viewer: PDF is at a fixed relative path from the slot base.
      // The init XML always defines the download button as pointing to
      // "pdf/compleet.pdf" — no DOM scanning needed.
      if (frameUrl.includes('turnpages.com') && frameUrl.includes('index_html5.html')) {
        const slotBase = frameUrl.replace(/\/index_html5\.html.*$/, '/');
        return { hasDownloadButton: true, pdfUrl: `${slotBase}pdf/compleet.pdf`, title: null };
      }

      const probe = await scanPageForPdfDownload(frame, frameUrl).catch(() => null);
      if (!probe) continue;
      if (probe.pdfUrl) return probe;

      if (probe.hasDownloadButton) {
        const intercepted = await this.interceptDownloadClickInFrame(page, frame);
        if (intercepted) {
          return { ...probe, pdfUrl: intercepted };
        }
      }
    }
    return null;
  }

  private async interceptDownloadClickInFrame(
    page: Page,
    frame: Frame,
  ): Promise<string | null> {
    try {
      const downloadEventPromise = page.waitForEvent('download', { timeout: 8_000 });

      await frame.evaluate(() => {
        const keywordRe = /(download|herunterladen|descargar|t[ée]l[ée]charger|scarica|pdf)/i;
        for (const el of Array.from(document.querySelectorAll('a, button, [role="button"]'))) {
          const label = ((el.textContent ?? '') + ' ' + (el.getAttribute('aria-label') ?? '')).trim();
          if (!keywordRe.test(label)) continue;
          (el as HTMLElement).click();
          (el as HTMLElement).dispatchEvent(
            new MouseEvent('click', { bubbles: true, cancelable: true }),
          );
          return;
        }
      });

      const download = await downloadEventPromise.catch(() => null);
      if (download) {
        await download.cancel().catch(() => undefined);
        return download.url();
      }
    } catch {
      // Best effort only.
    }
    return null;
  }

  private async tryExtractImagesFromSpreads(
    browser: Browser,
    flyerPageUrl: string,
    config: RetailerConfig,
    region: string,
  ): Promise<RawAsset | null> {
    const browserCtx = await newStealthContext(browser);
    const page = await browserCtx.newPage();
    let spreadsUrl: string | null = null;
    let spreadsData: unknown = null;

    page.on('response', async response => {
      const url = response.url();
      if (!/\/spreads\.json(?:\?|$)/i.test(url)) return;
      spreadsUrl = url;
      try {
        spreadsData = await response.json();
      } catch {
        // Best effort only.
      }
    });

    try {
      await page.goto(flyerPageUrl, {
        waitUntil: config.extraction.navigation_strategy ?? 'domcontentloaded',
        timeout: config.extraction.timeout_ms ?? 30_000,
      });
      await page.waitForTimeout(config.extraction.post_load_wait_ms ?? 5000);

      if (!Array.isArray(spreadsData) || !spreadsUrl) {
        return null;
      }

      const origin = new URL(spreadsUrl).origin;
      const imageUrls = this.extractImageUrlsFromSpreads(spreadsData, origin);
      if (imageUrls.length === 0) {
        return null;
      }

      const spreadsSlug = (() => {
        try {
          const segments = new URL(spreadsUrl).pathname.split('/').filter(Boolean);
          if (segments.length >= 2) return segments[segments.length - 2];
        } catch {
          // fallback below
        }
        return slugFromUrl(flyerPageUrl);
      })();

      const pageTitle = await page.title().catch(() => '');
      return {
        slug: spreadsSlug,
        sourceUrl: flyerPageUrl,
        region,
        imageUrls,
        title: pageTitle || undefined,
      };
    } finally {
      await browserCtx.close();
    }
  }

  private extractImageUrlsFromSpreads(spreadsData: unknown, origin: string): string[] {
    if (!Array.isArray(spreadsData)) return [];

    const seen = new Set<string>();
    const imageUrls: string[] = [];
    for (const spread of spreadsData) {
      if (!spread || typeof spread !== 'object') continue;
      const pages = (spread as { pages?: unknown }).pages;
      if (!Array.isArray(pages)) continue;

      for (const p of pages) {
        if (!p || typeof p !== 'object') continue;
        const images = (p as { images?: Record<string, unknown> }).images;
        if (!images || typeof images !== 'object') continue;

        const candidate =
          (images['at2400'] as string | undefined) ??
          (images['at2000'] as string | undefined) ??
          (images['at1600'] as string | undefined) ??
          (images['at1200'] as string | undefined) ??
          (images['at1000'] as string | undefined) ??
          (images['at800'] as string | undefined) ??
          (images['at600'] as string | undefined) ??
          (images['at200'] as string | undefined);

        if (!candidate || typeof candidate !== 'string') continue;
        const abs = /^https?:/i.test(candidate) ? candidate : new URL(candidate, origin).toString();
        if (seen.has(abs)) continue;
        seen.add(abs);
        imageUrls.push(abs);
      }
    }
    return imageUrls;
  }

  /**
   * Clicks an element identified by a retailer-specific CSS selector and
   * captures the resulting download URL or PDF navigation URL.
   * Used as a final fallback when the generic download-button heuristic fails
   * (e.g. the Ostermann pageflip viewer uses <div id="b-download">).
   */
  private async interceptClickBySelectorAndCapture(
    page: import('playwright').Page,
    selector: string,
    flyerPageUrl: string,
  ): Promise<string | null> {
    try {
      await page.waitForSelector(selector, { timeout: 8_000 });
    } catch {
      return null; // button not present on this page
    }

    try {
      // Use Playwright's native click (real pointer event with coordinates)
      // rather than synthetic JS click for custom viewer toolbars.
      const downloadPromise = page.waitForEvent('download', { timeout: 10_000 });
      await page.click(selector, { timeout: 5_000 });

      const download = await downloadPromise.catch(() => null);
      if (download) {
        await download.cancel().catch(() => undefined);
        return download.url();
      }

      // Fallback: click may have navigated to a direct PDF URL.
      const newUrl = page.url();
      if (newUrl !== flyerPageUrl && /\.pdf([?#].*)?$/i.test(newUrl)) {
        return newUrl;
      }
    } catch {
      // Best effort only.
    }
    return null;
  }

  /**
   * Clicks the download button on an iPaper (or similar) viewer page and
   * captures the signed PDF URL from the resulting download event.
   *
   * Tries known iPaper button IDs first (#modDownloadPdfBtn,
   * #modDownloadPdfListBtn), then falls back to any visible element whose
   * text contains "download" or "pdf".
   */
  private async interceptDownloadClick(page: import('playwright').Page): Promise<string | null> {
    try {
      const downloadEventPromise = page.waitForEvent('download', { timeout: 8_000 });

      await page.evaluate(() => {
        const ipaperBtn =
          (document.getElementById('modDownloadPdfBtn') as HTMLElement | null) ??
          (document.getElementById('modDownloadPdfListBtn') as HTMLElement | null);

        if (ipaperBtn) {
          ipaperBtn.style.display = 'block';
          ipaperBtn.style.visibility = 'visible';
          ipaperBtn.style.pointerEvents = 'auto';
          ipaperBtn.click();
          ipaperBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          return;
        }

        // Generic fallback: first visible element with download/pdf text
        const keywordRe = /(download|pdf)/i;
        for (const el of Array.from(document.querySelectorAll('a, button, [role="button"]'))) {
          const label = ((el.textContent ?? '') + ' ' + (el.getAttribute('aria-label') ?? '')).trim();
          if (keywordRe.test(label)) {
            (el as HTMLElement).click();
            return;
          }
        }
      });

      const download = await downloadEventPromise.catch(() => null);
      if (download) {
        await download.cancel().catch(() => undefined); // capture URL only, don't save
        return download.url();
      }
    } catch {
      // Interception failed — caller will surface the missing pdfUrl error
    }
    return null;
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