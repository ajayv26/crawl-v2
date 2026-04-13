/**
 * Strategy Auto-Discovery — Main Orchestrator
 *
 * Runs the full detection pipeline:
 *   1. Open URL with Playwright + attach network monitor
 *   2. Wait for page to settle
 *   3. DOM analysis (scroll, gallery scan, lazy-load detection)
 *   4. Network analysis (match providers, parse responses)
 *   5. Score all strategies
 *   6. Validate CSS selectors live
 *   7. Return report + generated YAML
 *
 * Usage:
 *   const detector = new StrategyDetector();
 *   const result = await detector.detect('https://www.lidl.de/c/online-prospekte/s10005610');
 *   fs.writeFileSync('retailers/lidl-de.yaml', result.yaml);
 */

import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { NetworkAnalyzer } from './NetworkAnalyzer';
import { DomAnalyzer } from './DomAnalyzer';
import { DownloadDetector } from './DownloadDetector';
import { StrategyScorer } from './StrategyScorer';
import { SelectorValidator } from './SelectorValidator';
import { YamlGenerator } from './YamlGenerator';
import { newStealthContext } from '../primitives/stealth';
import { KNOWN_PROVIDERS } from './signals';
import type { DetectionReport, DetectionSignal, GeneratedRetailerConfig, ValidatedSelector } from './discoveryTypes';
import type { DownloadButtonCandidate, DynamicPdfDownload } from './DownloadDetector';

interface CatalogExploreResult {
  signals: DetectionSignal[];
  buttons: DownloadButtonCandidate[];
  dynamicPdfs: DynamicPdfDownload[];
  /** Selectors validated on the catalog viewer page (e.g. a#downloadAsPdf) */
  catalogValidatedSelectors: ValidatedSelector[];
}

/**
 * EU GDPR consent dialog selectors — tried in priority order.
 * Covers: OneTrust, Cookiebot, Usercentrics, and plain-text German/French/English accept buttons.
 * Silent on failure — dialog may not exist or may already be dismissed.
 */
const CONSENT_ACCEPT_SELECTORS: readonly string[] = [
  // Usercentrics (Lidl, REWE, ALDI, dm, many German retailers)
  '[data-testid="uc-accept-all-button"]',
  // OneTrust (global)
  '#onetrust-accept-btn-handler',
  '#accept-recommended-btn-handler',
  // Cookiebot
  '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
  // Consentmanager (POCO, many German retailers)
  '#cmpbntyestxt',
  '.cmpboxbtnyes',
  '[id*="cmpbntyes"]',
  // German text patterns — most EU retailers in this system are German
  'button:has-text("Allen zustimmen")',
  'button:has-text("Alle akzeptieren")',
  'button:has-text("Alle zustimmen")',
  'button:has-text("Akzeptieren")',
  'button:has-text("Zustimmen")',
  // French
  'button:has-text("Tout accepter")',
  'button:has-text("Accepter tout")',
  // English fallback
  'button:has-text("Accept all")',
  'button:has-text("Accept All")',
  'button:has-text("Allow all cookies")',
  'button:has-text("Allow all")',
  // Generic data-attribute patterns
  '[data-testid*="accept-all" i]',
  '[data-cy*="accept" i]',
  '[id*="accept-all" i]',
  '[class*="accept-all" i]',
];

/**
 * URL path segments that disqualify a link from being a catalog viewer page.
 * These are listing, account, or utility pages — not individual catalog viewers.
 */
const NON_CATALOG_PATH_SEGMENTS =
  /\/(login|account|cart|search|datenschutz|impressum|agb|kontakt|hilfe|help|sitemap|jobs|karriere)/i;

export interface DiscoveryOptions {
  /** Override auto-derived retailer_id (e.g. 'lidl-de') */
  retailerId?: string;
  /** Override display_name (e.g. 'Lidl Germany') */
  displayName?: string;
  /** Run Chromium in headless mode (default: true) */
  headless?: boolean;
  /** Page navigation timeout ms (default: 45 000) */
  timeoutMs?: number;
  /** Extra ms to wait after domcontentloaded for JS to settle (default: 2 500) */
  settleMs?: number;
}

export interface DiscoveryResult {
  report: DetectionReport;
  yaml: string;
  config: GeneratedRetailerConfig;
}

export class StrategyDetector {
  private readonly _network = new NetworkAnalyzer();
  private readonly _dom = new DomAnalyzer();
  private readonly _downloads = new DownloadDetector();
  private readonly _scorer = new StrategyScorer();
  private readonly _validator = new SelectorValidator();
  private readonly _yaml = new YamlGenerator();

  async detect(url: string, options: DiscoveryOptions = {}): Promise<DiscoveryResult> {
    const {
      retailerId = YamlGenerator.retailerIdFromUrl(url),
      displayName = YamlGenerator.displayNameFromUrl(url),
      headless = true,
      timeoutMs = 45_000,
      settleMs = 2_500,
    } = options;

    let browser: Browser | undefined;
    let page: Page | undefined;

    try {
      browser = await chromium.launch({
        headless,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled'],
      });

      // Use stealth context so navigator.webdriver, window.chrome, and plugins
      // are patched before any site scripts run. Without this, Cloudflare/DataDome
      // fingerprint the headless browser and serve a challenge page or empty DOM.
      // Accept-Language prefers German since most supported retailers are German/EU.
      const context = await newStealthContext(browser, {
        extraHTTPHeaders: {
          'Accept-Language': 'de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });

      page = await context.newPage();

      // ── Step 1: Attach network monitor BEFORE navigation ──────────────────
      this._network.attach(page);

      // ── Step 2: Navigate ──────────────────────────────────────────────────
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      // Wait for network idle (SPA rendering), fall back to fixed settle on timeout
      await page.waitForLoadState('networkidle', { timeout: settleMs * 3 }).catch(
        () => page?.waitForTimeout(settleMs),
      );

      // ── Step 2b: Dismiss GDPR consent dialog ─────────────────────────────
      // EU retailers (especially German) show a full-screen consent overlay before
      // any catalog content is visible. DOM analysis on an unconsented page scans
      // the overlay, not the actual page — yielding zero useful signals.
      await this._dismissConsent(page);

      // ── Step 3: DOM analysis (includes scroll) ────────────────────────────
      const domResult = await this._dom.analyse(page);

      // ── Step 4: Enhanced PDF/Download detection (DOM only, no network wait) ─
      const downloadResult = await this._downloads.analyzeDownloads(page);

      // ── Step 4b: Explore catalog page(s) for deeper download detection ─────
      // Score all candidate URLs from the listing page and try the top 2 so that
      // a promo banner or navigation link in position 1 doesn't block discovery.
      const allCandidates = [
        ...domResult.findings.flyerLinks.flatMap((l) => l.samples),
        ...domResult.findings.pdfDirectLinks.flatMap((l) => l.samples),
      ];
      const bestFlyerSelector = domResult.findings.flyerLinks[0]?.selector;
      const topCatalogUrls = this._selectTopCatalogUrls(url, allCandidates, 2);

      // Explore candidates concurrently; ignore individual failures so that
      // a broken first link doesn't prevent the second from providing signals.
      const catalogExploreResults = topCatalogUrls.length > 0
        ? await Promise.all(
            topCatalogUrls.map((flyerUrl) =>
              this._exploreCatalogPage(context, flyerUrl, timeoutMs, bestFlyerSelector).catch(
                () => undefined,
              ),
            ),
          )
        : [];

      // Merge all non-null results into a single CatalogExploreResult
      const catalogExplore: CatalogExploreResult | undefined = catalogExploreResults.some(
        (r) => r !== undefined,
      )
        ? {
            signals: catalogExploreResults.flatMap((r) => r?.signals ?? []),
            buttons: catalogExploreResults.flatMap((r) => r?.buttons ?? []),
            dynamicPdfs: catalogExploreResults.flatMap((r) => r?.dynamicPdfs ?? []),
            catalogValidatedSelectors: catalogExploreResults.flatMap(
              (r) => r?.catalogValidatedSelectors ?? [],
            ),
          }
        : undefined;

      // Use first successfully explored URL for report.catalogPageUrl
      const catalogFlyerUrl = topCatalogUrls[0];

      // ── Step 5: Network analysis — runs AFTER catalog page so its API calls ─
      // (Publitas account ID calls, Leaflets API endpoints, etc.) are included.
      const networkResult = this._network.analyse();

      // ── Step 6: Score strategies ──────────────────────────────────────────
      const allSignals: DetectionSignal[] = [
        ...networkResult.signals,
        ...domResult.signals,
        ...downloadResult.signals,
        ...(catalogExplore?.signals ?? []),
      ];
      const strategyScores = this._scorer.score(allSignals);
      const topScore = strategyScores[0];

      // ── Step 7: Validate CSS selectors live ───────────────────────────────
      // Run on the listing page AND merge in catalog page results.
      // Selectors like a#downloadAsPdf only exist on catalog viewer pages and
      // are missed if we only scan the listing page.
      const listingSelectors = await this._validator.validate(page, bestFlyerSelector);
      const validatedSelectors = this._mergeValidatedSelectors(
        listingSelectors,
        catalogExplore?.catalogValidatedSelectors ?? [],
      );

      // ── Step 8: Build report ──────────────────────────────────────────────
      const detectedApiEndpoint =
        this._network.findApiEndpoint(topScore.strategy) ??
        this._network.findApiEndpoint('pdf-api') ??
        this._network.findApiEndpoint('publitas-api') ??
        // Fallback: any XHR/fetch whose body contained pdfUrl/pdf_url regardless
        // of whether its hostname is in KNOWN_PROVIDERS. Covers unknown retailer APIs.
        this._network.findApiEndpointFromBodySignals();

      const report: DetectionReport = {
        url,
        pageTitle: domResult.findings.pageTitle,
        analyzedAt: new Date().toISOString(),
        totalRequests: this._network.capturedRequests.length,
        networkFindings: networkResult.findings,
        domFindings: domResult.findings,
        downloadFindings: (() => {
          const allButtons = [
            ...downloadResult.buttons,
            ...(catalogExplore?.buttons ?? []),
          ];
          const allDynamicPdfs = [
            ...downloadResult.dynamicPdfs,
            ...(catalogExplore?.dynamicPdfs ?? []),
          ];
          if (allButtons.length === 0 && allDynamicPdfs.length === 0) return undefined;
          return {
            downloadButtons: allButtons.map((b) => ({
              selector: b.selector,
              text: b.text,
              confidence: b.confidence,
              reason: b.reason,
            })),
            dynamicPdfs: allDynamicPdfs.map((d) => ({
              url: d.url,
              confidence: d.confidence,
              reason: d.reason,
            })),
          };
        })(),
        strategyScores,
        recommended: topScore.strategy,
        confidence: topScore.confidence,
        validatedSelectors,
        detectedApiEndpoint,
        catalogPageUrl: catalogFlyerUrl,
      };

      // ── Step 8: Generate YAML ─────────────────────────────────────────────
      const { yaml, config } = this._yaml.generate(url, report, retailerId, displayName);

      return { report, yaml, config };
    } finally {
      await page?.close().catch(() => undefined);
      await browser?.close().catch(() => undefined);
    }
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /**
   * Dismiss GDPR/cookie consent dialogs that block DOM analysis on EU sites.
   * Tries selectors in priority order, stops on the first successful click.
   * Called after page navigation settles — before DOM analysis.
   */
  private async _dismissConsent(page: Page): Promise<void> {
    for (const selector of CONSENT_ACCEPT_SELECTORS) {
      try {
        const btn = page.locator(selector).first();
        if ((await btn.count()) === 0) continue;
        if (!(await btn.isVisible({ timeout: 600 }).catch(() => false))) continue;
        await btn.click({ timeout: 2_000 });
        // Wait for the overlay animation to complete before DOM analysis
        await page.waitForTimeout(900);
        return;
      } catch {
        // Not found, not visible, or click failed — try next
      }
    }
  }

  /**
   * Score all candidate URLs and return the top `limit` most likely catalog viewer URLs.
   *
   * Scoring rationale:
   *   +4  URL matches a known provider domain (strongest possible signal)
   *   +3  URL is cross-domain from the listing page (viewer hosted externally)
   *   +2  URL path contains viewer-specific segments (/ar/, /l/, /viewer/)
   *   +1  URL path contains catalog-keyword segments
   *   -3  URL path contains disqualifying segments (/login, /account/, etc.)
   *   Skipped: URL is identical to the listing page (same host + path)
   *
   * Returning up to `limit` candidates allows exploring multiple pages when the
   * first link is a promo banner or navigation link rather than a real viewer.
   *
   * Returns empty array if no candidate scores above zero.
   */
  private _selectTopCatalogUrls(
    listingUrl: string,
    candidates: string[],
    limit: number = 1,
  ): string[] {
    if (candidates.length === 0) return [];

    const CATALOG_PATH_KEYWORDS =
      /\/(prospekt|catalog|flyer|brochure|leaflet|folder|folheto|tilbud|angebote|publication)/i;

    const scored: Array<{ url: string; score: number }> = [];

    for (const candidate of candidates) {
      try {
        const listing = new URL(listingUrl);
        const cand = new URL(candidate);

        // Skip if it's the exact same page (query string variants of the listing)
        if (listing.hostname === cand.hostname && listing.pathname === cand.pathname) continue;

        let score = 0;

        // Known catalog platform domain — highest priority
        if (KNOWN_PROVIDERS.some((p) => p.urlPattern.test(candidate))) score += 4;

        // Cross-domain viewer (e.g. view.publitas.com, leaflets.kaufland.com)
        if (cand.hostname !== listing.hostname) score += 3;

        // Viewer-like path segments
        const path = cand.pathname;
        if (/\/(ar|l)\//i.test(path)) score += 2;
        if (/\/(viewer|view|catalog-view|flyer-view)/i.test(path)) score += 2;
        if (CATALOG_PATH_KEYWORDS.test(path)) score += 1;

        // Disqualify utility / account / legal pages
        if (NON_CATALOG_PATH_SEGMENTS.test(path)) score -= 3;

        if (score > 0) scored.push({ url: candidate, score });
      } catch {
        // Malformed URL — skip
      }
    }

    // Deduplicate by URL, sort descending, return top `limit`
    const seen = new Set<string>();
    return scored
      .sort((a, b) => b.score - a.score)
      .filter(({ url }) => {
        if (seen.has(url)) return false;
        seen.add(url);
        return true;
      })
      .slice(0, limit)
      .map(({ url }) => url);
  }

  /**
   * Open the best catalog/flyer URL in a new tab within the same browser context.
   * Runs three rounds of analysis:
   *   1. Consent dismissal  — overlay may appear again on the viewer page
   *   2. Download detection — buttons visible immediately
   *   3. Menu scan          — buttons hidden behind hamburger / toolbar menus
   *   4. DOM fingerprints + selector validation on the catalog viewer page
   *
   * The network monitor is attached so any API calls made by the viewer are
   * captured and included in the network-signal analysis (Step 5).
   */
  private async _exploreCatalogPage(
    context: BrowserContext,
    flyerUrl: string,
    timeoutMs: number,
    bestFlyerSelector: string | undefined,
  ): Promise<CatalogExploreResult> {
    const catalogPage = await context.newPage();
    try {
      // Attach so viewer API calls are captured alongside the listing page calls
      this._network.attach(catalogPage);

      await catalogPage.goto(flyerUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      // SPA catalog viewers render asynchronously — wait for network idle
      await catalogPage.waitForLoadState('networkidle', { timeout: 8_000 }).catch(
        () => catalogPage.waitForTimeout(2_500),
      );

      // Dismiss consent on the catalog page too — some platforms show it independently
      await this._dismissConsent(catalogPage);

      // Round 1: buttons visible without any interaction
      const pageButtons = await this._downloads.detectButtons(catalogPage);

      // Round 2: buttons hidden behind menus / toolbars
      const { buttons: menuButtons, signals: menuSignals } =
        await this._downloads.analyzeMenuDownloads(catalogPage);

      // Round 3: validate selectors on the catalog viewer page.
      // Selectors like a#downloadAsPdf ONLY exist here, not on the listing page.
      const catalogValidatedSelectors = await this._validator.validate(catalogPage, bestFlyerSelector);

      // Merge, deduplicate, and tag the source for the CLI report
      const seen = new Set<string>();
      const allButtons: DownloadButtonCandidate[] = [];

      for (const btn of pageButtons) {
        const key = `${btn.selector}|${btn.text}`;
        if (!seen.has(key)) {
          seen.add(key);
          allButtons.push({ ...btn, reason: `[catalog-page] ${btn.reason}` });
        }
      }
      for (const btn of menuButtons) {
        const key = `${btn.selector}|${btn.text}`;
        if (!seen.has(key)) {
          seen.add(key);
          allButtons.push({ ...btn, reason: `[catalog-menu] ${btn.reason}` });
        }
      }

      // Scan DOM fingerprints on the catalog viewer page.
      // Critical: iPaper #modDownloadPdfBtn and Publitas a#downloadAsPdf only
      // appear on the viewer page, not the listing page. Without this scan the
      // StrategyScorer never sees the pdf-browser signal needed to override the
      // image-api signal emitted by the iPaper network provider.
      const fingerprintSignals = await this._dom.scanFingerprints(catalogPage).catch(() => []);

      const signals: DetectionSignal[] = [...menuSignals, ...fingerprintSignals];
      const highConf = allButtons.filter((b) => b.confidence >= 0.65);
      if (highConf.length > 0) {
        signals.push({
          type: 'dom',
          strategy: 'pdf-browser',
          weight: 0.85,
          detail: `Catalog page: ${highConf.length} high-confidence download button(s) (${highConf
            .slice(0, 3)
            .map((b) => `"${b.text.slice(0, 20)}"`)
            .join(', ')})`,
        });
      }

      return { signals, buttons: allButtons, dynamicPdfs: [], catalogValidatedSelectors };
    } finally {
      await catalogPage.close().catch(() => undefined);
    }
  }

  /**
   * Merge listing-page and catalog-page selector validation results.
   * For each field, the catalog page result wins when it passes and the
   * listing page result did not — viewer-specific selectors (a#downloadAsPdf)
   * only exist there.
   */
  private _mergeValidatedSelectors(
    listing: ValidatedSelector[],
    catalog: ValidatedSelector[],
  ): ValidatedSelector[] {
    const merged = [...listing];
    for (const catSel of catalog) {
      const existing = merged.find((s) => s.name === catSel.name);
      if (!existing) {
        merged.push(catSel);
      } else if (catSel.passed && !existing.passed) {
        merged[merged.indexOf(existing)] = catSel;
      }
    }
    return merged;
  }
}
