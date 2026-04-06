/**
 * Strategy Auto-Discovery — DOM Analyzer
 *
 * Scans the rendered page for strategy signals:
 *   - Flyer / catalog navigation links
 *   - Direct PDF anchor tags
 *   - Image gallery patterns + lazy-load detection
 *   - Iframe embeds (iPaper, Publitas, Issuu, etc.)
 *   - Scroll-depth images (new images appearing after scrolling)
 */

import type { Page } from 'playwright';
import type {
  CandidateLink,
  DetectionSignal,
  DomFindings,
  ImageGalleryFinding,
  IframeFinding,
} from './discoveryTypes';
import {
  FLYER_LINK_SELECTORS,
  PDF_DIRECT_SELECTORS,
  IMAGE_GALLERY_SELECTORS,
  KNOWN_PROVIDERS,
} from './signals';

const SCROLL_WAIT_MS = 1800;

export class DomAnalyzer {
  async analyse(page: Page): Promise<{ findings: DomFindings; signals: DetectionSignal[] }> {
    const signals: DetectionSignal[] = [];

    const pageTitle = await page.title().catch(() => 'Unknown');

    const [flyerLinks, pdfDirectLinks, imageGalleries, iframes, lazyLoadDetected] =
      await Promise.all([
        this._scanLinks(page, FLYER_LINK_SELECTORS),
        this._scanLinks(page, PDF_DIRECT_SELECTORS),
        this._scanImageGalleries(page),
        this._scanIframes(page),
        this._detectLazyLoad(page),
      ]);

    const scrollDepthImages = await this._countScrollImages(page);

    // ── Build signals ────────────────────────────────────────────────────────

    if (flyerLinks.length > 0) {
      const total = flyerLinks.reduce((s, l) => s + l.count, 0);
      signals.push({
        type: 'dom',
        strategy: 'pdf-api',
        weight: 0.35,
        detail: `${total} flyer navigation links found in DOM`,
      });
    }

    if (pdfDirectLinks.length > 0) {
      const total = pdfDirectLinks.reduce((s, l) => s + l.count, 0);
      signals.push({
        type: 'dom',
        strategy: 'pdf-browser',
        weight: 0.55,
        detail: `${total} direct .pdf anchor links in DOM`,
      });
    }

    if (imageGalleries.length > 0) {
      const totalImages = imageGalleries.reduce((s, g) => s + g.imageCount, 0);
      signals.push({
        type: 'dom',
        strategy: lazyLoadDetected ? 'image-browser' : 'image-api',
        weight: 0.50,
        detail: `Image gallery: ${totalImages} images across ${imageGalleries.length} selector(s)`,
      });
    }

    if (lazyLoadDetected || scrollDepthImages > 0) {
      signals.push({
        type: 'dom',
        strategy: 'image-browser',
        weight: 0.45,
        detail: `Lazy-loading detected; ${scrollDepthImages} new images appear on scroll`,
      });
    }

    for (const iframe of iframes) {
      if (!iframe.src) continue;
      const provider = KNOWN_PROVIDERS.find((p) => p.urlPattern.test(iframe.src));
      if (provider) {
        signals.push({
          type: 'dom',
          strategy: provider.strategy,
          weight: provider.confidence * 0.9,
          detail: `Iframe with known provider: ${provider.name}`,
        });
      } else {
        signals.push({
          type: 'dom',
          strategy: 'pdf-browser',
          weight: 0.25,
          detail: `Unknown iframe: ${iframe.src.slice(0, 80)}`,
        });
      }
    }

    return {
      findings: {
        pageTitle,
        flyerLinks,
        pdfDirectLinks,
        imageGalleries,
        iframes,
        lazyLoadDetected,
        scrollDepthImages,
      },
      signals,
    };
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private async _scanLinks(page: Page, selectors: string[]): Promise<CandidateLink[]> {
    const results: CandidateLink[] = [];

    for (const selector of selectors) {
      try {
        const count = await page.$$eval(selector, (els) => els.length).catch(() => 0);
        if (count === 0) continue;

        const samples = await page
          .$$eval(selector, (els) =>
            (els as HTMLAnchorElement[])
              .slice(0, 3)
              .map((el) => el.href || el.getAttribute('href') || '')
              .filter(Boolean),
          )
          .catch(() => [] as string[]);

        results.push({ selector, count, samples });
      } catch {
        // Selector may not be supported — skip
      }
    }

    return results;
  }

  private async _scanImageGalleries(page: Page): Promise<ImageGalleryFinding[]> {
    const results: ImageGalleryFinding[] = [];

    for (const selector of IMAGE_GALLERY_SELECTORS) {
      try {
        const imageCount = await page.$$eval(selector, (els) => els.length).catch(() => 0);
        if (imageCount < 3) continue;

        const hasLazyLoad = await page
          .$$eval(selector, (imgs) =>
            (imgs as HTMLImageElement[]).some(
              (img) =>
                img.hasAttribute('data-src') ||
                img.getAttribute('loading') === 'lazy' ||
                img.hasAttribute('data-lazy'),
            ),
          )
          .catch(() => false);

        results.push({ selector, imageCount, hasLazyLoad });
      } catch {
        // Skip
      }
    }

    return results;
  }

  private async _scanIframes(page: Page): Promise<IframeFinding[]> {
    try {
      return await page.$$eval('iframe', (iframes) =>
        (iframes as HTMLIFrameElement[]).map((el) => ({
          src: el.src || el.getAttribute('data-src') || '',
          knownProvider: undefined,
        })),
      );
    } catch {
      return [];
    }
  }

  private async _detectLazyLoad(page: Page): Promise<boolean> {
    try {
      return await page.evaluate(() =>
        document.querySelectorAll('[data-src], [loading="lazy"], [data-lazy-src], [data-original]').length > 0,
      );
    } catch {
      return false;
    }
  }

  private async _countScrollImages(page: Page): Promise<number> {
    try {
      const countLoaded = (): Promise<number> =>
        page.$$eval('img', (imgs) =>
          (imgs as HTMLImageElement[]).filter((i) => i.src && !i.src.startsWith('data:')).length,
        );

      const before = await countLoaded().catch(() => 0);

      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight * 0.4));
      await page.waitForTimeout(SCROLL_WAIT_MS / 2);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight * 0.8));
      await page.waitForTimeout(SCROLL_WAIT_MS / 2);

      const after = await countLoaded().catch(() => 0);
      await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);

      return Math.max(0, after - before);
    } catch {
      return 0;
    }
  }
}
