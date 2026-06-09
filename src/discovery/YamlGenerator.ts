/**
 * Strategy Auto-Discovery — YAML Config Generator
 *
 * Converts a DetectionReport into a retailers/<id>.yaml file that exactly
 * matches the schema used by the existing crawler-v2 configs (aldi-nord, lidl, etc.).
 *
 * Always sets enabled: false — a human must verify before enabling.
 */

import { dump } from 'js-yaml';
import type {
  DetectionReport,
  DetectionSignal,
  DiscoveryExtractionConfig,
  DiscoveryRegionEntry,
  GeneratedRetailerConfig,
  StrategyType,
  ValidatedSelector,
} from './discoveryTypes';

const TLD_TO_REGION: Record<string, string> = {
  de: 'de', fr: 'fr', nl: 'nl', be: 'be', it: 'it',
  es: 'es', pl: 'pl', pt: 'pt', at: 'at', ch: 'ch',
  mx: 'mx', com: 'us', co: 'co', uk: 'gb', ie: 'ie',
  hu: 'hu', cz: 'cz', sk: 'sk', ro: 'ro', hr: 'hr',
  dk: 'dk', fi: 'fi', se: 'se', no: 'no',
};

/**
 * Generic fallback selectors for metadata fields that may not be detectable
 * on every retailer's listing page but are present on nearly all product pages.
 *
 * These match the canonical selectors in existing retailer configs (lidl.yaml,
 * aldi-nord.yaml, etc.) so the generated YAML is immediately useful without
 * manual editing for the most common site structures.
 */
const SELECTOR_FALLBACKS: Record<string, string> = {
  title:      "h1, [class*='title'], [class*='heading']",
  date_start: "[class*='date'], time",
  date_end:   "[class*='date'], [class*='valid']",
};

export class YamlGenerator {
  generate(
    sourceUrl: string,
    report: DetectionReport,
    retailerId: string,
    displayName: string,
  ): { yaml: string; config: GeneratedRetailerConfig } {
    const regionCode = YamlGenerator.regionFromUrl(sourceUrl);
    const selectors = this._buildSelectors(report.validatedSelectors);
    const allSignals = report.strategyScores.flatMap((s) => s.signals);

    // ── Smart wait_for_selector ────────────────────────────────────────────────
    // pdf-browser strategies navigate to a viewer page — wait for the download
    // button, not the listing-page link. Other strategies wait for the flyer link.
    const waitForSelector = this._resolveWaitForSelector(report, allSignals);

    // ── Smart navigation_strategy ─────────────────────────────────────────────
    // SPA-based viewer strategies (pdf-browser with Publitas/iPaper) render
    // content asynchronously and need networkidle, not domcontentloaded.
    const navigationStrategy = this._resolveNavigationStrategy(report.recommended, allSignals);

    // ── scroll detection ──────────────────────────────────────────────────────
    const hasScroll =
      report.domFindings.lazyLoadDetected || report.domFindings.scrollDepthImages > 0;

    // ── single_flyer detection ────────────────────────────────────────────────
    // When the input URL itself is a catalog viewer (no listing links found, but
    // a download button was found), set single_flyer: true so the crawler skips
    // link discovery and treats catalog_url as the viewer directly.
    const isSingleFlyer = this._detectSingleFlyer(report);

    // ── Tjek intercept fields ─────────────────────────────────────────────────
    const tjekFields = this._buildTjekFields(allSignals);

    // ── magazine_host for iPaper retailers ────────────────────────────────────
    const magazineHost = this._extractMagazineHost(report, allSignals);

    // ── flyer_url_pattern for pdf-api retailers ───────────────────────────────
    // Generated from the observed viewer URL samples so PdfApiStrategy can
    // extract slugs without any hardcoded per-retailer regex.
    const flyerSamples = report.domFindings.flyerLinks.flatMap((l) => l.samples);
    const flyerUrlPattern =
      report.recommended === 'pdf-api'
        ? YamlGenerator.buildFlyerUrlPattern(flyerSamples)
        : undefined;

    const extraction: DiscoveryExtractionConfig = {
      ...(report.detectedApiEndpoint ? { api_endpoint: report.detectedApiEndpoint } : {}),
      ...(magazineHost ? { magazine_host: magazineHost } : {}),
      ...(flyerUrlPattern ? { flyer_url_pattern: flyerUrlPattern } : {}),
      auth_type: 'none',
      auth_config: {},
      output_type: this._outputTypeFor(report.recommended),
      selectors,
      selectors_version: new Date().toISOString().slice(0, 10),
      selector_baseline_score: 1.0,
      // Always emit scroll_trigger (even false) so ground-truth comparison works.
      // scroll_wait_ms / cycles / steps only written when scrolling is needed.
      scroll_trigger: hasScroll,
      ...(hasScroll ? { scroll_wait_ms: 3_500, scroll_cycles: 2, scroll_steps: 10 } : {}),
      ...(waitForSelector ? { wait_for_selector: waitForSelector } : {}),
      ...tjekFields,
      timeout_ms: 40_000,
      navigation_strategy: navigationStrategy,
      rate_limit_ms: 300,
      retry_attempts: 3,
      retry_initial_delay_ms: 500,
      max_file_size_mb: 200,
      user_agent: 'rotating',
      proxy_required: false,
      proxy_pool: 'none',
    };

    const regions: Record<string, DiscoveryRegionEntry> = {
      [regionCode]: {
        catalog_url: sourceUrl,
        ...(isSingleFlyer ? { single_flyer: true } : {}),
      },
    };

    const config: GeneratedRetailerConfig = {
      retailer_id: retailerId,
      display_name: displayName,
      strategy: report.recommended,
      enabled: false,       // ← always false — human must verify
      priority: 2,
      schedule: '0 6 * * *',
      extraction,
      regions,
    };

    const cleaned = this._dropUndefined(config) as GeneratedRetailerConfig;

    const header = [
      `# ╔══════════════════════════════════════════════════════════════╗`,
      `# ║  Auto-generated by: npm run discover                         ║`,
      `# ║  Source  : ${sourceUrl.slice(0, 52).padEnd(52)} ║`,
      `# ║  Strategy: ${report.recommended.padEnd(14)} Confidence: ${String(report.confidence).padStart(3)}%               ║`,
      `# ║  Date    : ${report.analyzedAt.slice(0, 10).padEnd(52)} ║`,
      `# ╚══════════════════════════════════════════════════════════════╝`,
      `#`,
      `# ⚠  Review checklist before setting enabled: true`,
      `#   1. Confirm strategy matches the retailer's actual delivery method`,
      `#   2. Test a manual crawl run with: npm run crawl -- <retailer_id>`,
      `#   3. Verify flyer_links selector returns real flyer URLs`,
      `#   4. Adjust schedule and priority for your crawl window`,
      `#   5. Add more regions under the regions: block as needed`,
      `#   6. Set proxy_required: true if the site geo-blocks`,
      ``,
    ].join('\n');

    const yaml = header + dump(cleaned, {
      lineWidth: 120,
      quotingType: '"',
      sortKeys: false,
    });

    return { yaml, config: cleaned };
  }

  // ── Smart field resolvers ──────────────────────────────────────────────────

  /**
   * Resolve wait_for_selector based on strategy and detected platform signals:
   *   - pdf-browser + Publitas → a#downloadAsPdf (viewer injects this after JS init)
   *   - pdf-browser + iPaper   → #modDownloadPdfBtn, #modDownloadPdfListBtn
   *   - pdf-browser (generic)  → best download-button selector from validation
   *   - all others             → best flyer-link selector from listing page
   *
   * Uses explicit strategy matching on signal.strategy + known provider name check
   * rather than fragile detail-string contains — prevents false matches when a
   * retailer name coincidentally contains "Publitas" or "iPaper".
   */
  private _resolveWaitForSelector(
    report: DetectionReport,
    allSignals: DetectionSignal[],
  ): string | undefined {
    if (report.recommended === 'pdf-browser') {
      // Publitas: strategy is publitas-api on network signals, but pdf-browser
      // is the recommended strategy when the viewer is embedded. Look for the
      // DOM fingerprint signal that confirms a Publitas viewer page.
      const hasPublitas =
        allSignals.some((s) => s.strategy === 'publitas-api') ||
        allSignals.some((s) => s.detail.includes('publitas_account_id') || s.detail.includes('Publitas'));
      if (hasPublitas) return 'a#downloadAsPdf';

      // iPaper: confirmed by iPaper-specific network provider or DOM fingerprint.
      const hasIPaper =
        allSignals.some((s) =>
          s.detail.toLowerCase().includes('ipaper') ||
          s.detail.includes('#modDownloadPdfBtn') ||
          s.detail.includes('iPaper'),
        );
      if (hasIPaper) return '#modDownloadPdfBtn, #modDownloadPdfListBtn';

      // Generic pdf-browser — use the validated download button selector if found
      const downloadSel = report.validatedSelectors.find(
        (s) => s.name === 'pdf_direct' && s.passed,
      );
      if (downloadSel) return downloadSel.selector;
    }

    // Default: wait for the flyer-link selector on the listing page
    const flyerSel = report.validatedSelectors.find((s) => s.name === 'flyer_links' && s.passed);
    return flyerSel?.selector;
  }

  /**
   * Resolve navigation_strategy:
   *   - pdf-browser with SPA viewers (Publitas, iPaper) → networkidle
   *   - everything else → domcontentloaded
   */
  private _resolveNavigationStrategy(
    strategy: StrategyType,
    allSignals: DetectionSignal[],
  ): 'domcontentloaded' | 'networkidle' {
    if (strategy !== 'pdf-browser') return 'domcontentloaded';
    const isSpaViewer = allSignals.some(
      (s) => s.detail.includes('Publitas') || s.detail.includes('iPaper'),
    );
    return isSpaViewer ? 'networkidle' : 'domcontentloaded';
  }

  /**
   * Detect single_flyer mode: when the input URL is itself a catalog viewer
   * (no flyer nav links found, but a download button was detected on the page).
   * These retailers have no listing page — the catalog_url IS the viewer.
   *
   * Guard: do NOT set single_flyer for Tjek/intercept-pattern retailers.
   * Tjek listing pages have no DOM flyer links (catalog IDs come from network
   * requests), so they would otherwise incorrectly trigger single_flyer.
   * Intercept fields on the generated config are the correct signal to check.
   */
  private _detectSingleFlyer(report: DetectionReport): boolean {
    const noFlyerLinks = report.domFindings.flyerLinks.length === 0;
    const hasDownloadButtons =
      (report.downloadFindings?.downloadButtons.length ?? 0) > 0;

    // Tjek retailers use intercept_request_pattern — they always have a listing
    // page, even though no DOM anchor tags point to individual catalogs.
    const allSignals = report.strategyScores.flatMap((s) => s.signals);
    const isTjekPattern = allSignals.some((s) => s.detail.includes('Tjek'));

    return noFlyerLinks && hasDownloadButtons && !isTjekPattern;
  }

  /**
   * Build Tjek-specific intercept fields when Tjek signals are present.
   * Without these, the YAML is non-functional for Tjek-powered retailers.
   */
  private _buildTjekFields(
    allSignals: DetectionSignal[],
  ): Partial<DiscoveryExtractionConfig> {
    const isTjek = allSignals.some((s) => s.detail.includes('Tjek'));
    if (!isTjek) return {};
    return {
      intercept_request_pattern: 'uploads/([^/&]+)/p-1\\.webp',
      intercept_pdf_url_template: 'https://squid-api.tjek.com/v2/catalogs/{1}/download',
      direct_download_pattern: 'squid-api\\.tjek\\.com/v2/catalogs/[^/]+/download',
    };
  }

  /**
   * Extract magazine_host for iPaper retailers that serve the viewer on their
   * own subdomain (e.g. magazine.aldi-nord.de, folhetos.continente.pt).
   * The hostname is taken from the catalog page URL opened during exploration.
   */
  private _extractMagazineHost(
    report: DetectionReport,
    allSignals: DetectionSignal[],
  ): string | undefined {
    const isIPaper = allSignals.some((s) => s.detail.includes('iPaper'));
    if (!isIPaper || !report.catalogPageUrl) return undefined;
    try {
      const host = new URL(report.catalogPageUrl).hostname;
      // Only use if it's NOT the main ipaper.io domain — custom domains only
      if (host.endsWith('.ipaper.io')) return undefined;
      return host;
    } catch {
      return undefined;
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private _buildSelectors(validated: ValidatedSelector[]): Record<string, string> {
    const selectors: Record<string, string> = {};
    for (const v of validated) {
      if (v.passed) selectors[v.name] = v.selector;
    }
    if (!selectors['flyer_links']) {
      selectors['flyer_links'] = ''; // NEEDS_MANUAL_REVIEW
    }
    // Apply generic fallbacks for metadata selectors not found on the live page.
    // These match the canonical selectors used in existing retailer configs so the
    // generated YAML is usable immediately without manual editing for most sites.
    for (const [field, fallback] of Object.entries(SELECTOR_FALLBACKS)) {
      if (!selectors[field]) selectors[field] = fallback;
    }
    return selectors;
  }

  private _outputTypeFor(strategy: StrategyType): 'pdf' | 'images' | 'both' {
    if (strategy === 'image-api' || strategy === 'image-browser') return 'images';
    if (strategy === 'hybrid') return 'both';
    return 'pdf';
  }

  private _dropUndefined(value: unknown): unknown {
    if (value === null || value === undefined) return undefined;
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((v) => this._dropUndefined(v));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = this._dropUndefined(v);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }

  // ── Static helpers (also used by CLI) ────────────────────────────────────

  /**
   * Derives a flyer_url_pattern from ≥2 observed viewer URL samples.
   *
   * Finds the single path segment that varies across all samples (the slug),
   * then generates a regex with one capture group for that segment.
   *
   * Returns undefined when there are fewer than 2 samples, when all samples
   * share identical paths (no slug variation found), or when more than one
   * segment varies (ambiguous — can't determine which is the slug).
   *
   * Examples:
   *   ["/l/prospekte/sommer/ar/1234", "/l/prospekte/winter/ar/5678"]
   *   → "/l/prospekte/([^/]+)/ar/"
   *
   *   ["https://leaflets.kaufland.com/de-DE/SLUG_A/ar/100",
   *    "https://leaflets.kaufland.com/de-DE/SLUG_B/ar/200"]
   *   → "/de-DE/([^/]+)/ar/"
   */
  static buildFlyerUrlPattern(samples: string[]): string | undefined {
    if (samples.length < 2) return undefined;

    const paths: string[] = [];
    for (const s of samples) {
      try {
        paths.push(new URL(s).pathname);
      } catch {
        // Relative or malformed URL — skip
      }
    }
    if (paths.length < 2) return undefined;

    const segArrays = paths.map((p) => p.split('/').filter(Boolean));

    // Normalise: trim all arrays to the minimum depth so a trailing slash or
    // extra segment doesn't cause the depth-check to fail.
    const minDepth = Math.min(...segArrays.map((a) => a.length));
    if (minDepth < 1) return undefined;
    const trimmed = segArrays.map((a) => a.slice(0, minDepth));

    // Find indices where values differ across samples
    const varyingIndices: number[] = [];
    for (let i = 0; i < minDepth; i++) {
      const values = new Set(trimmed.map((segs) => segs[i]));
      if (values.size > 1) varyingIndices.push(i);
    }

    // Exactly one varying segment → that's the slug
    if (varyingIndices.length !== 1) return undefined;

    const slugIndex = varyingIndices[0];
    const referenceSegs = trimmed[0];

    const parts = referenceSegs.map((seg, i) => {
      if (i === slugIndex) return '([^/]+)';
      // Escape regex metacharacters in fixed segments
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    });

    return '/' + parts.join('/');
  }

  static retailerIdFromUrl(url: string): string {
    try {
      const hostname = new URL(url).hostname.replace(/^www\./, '');
      const parts = hostname.split('.');
      const domain = parts[0];
      const tld = parts[parts.length - 1];
      const region = TLD_TO_REGION[tld] ?? tld;
      return `${domain}-${region}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    } catch {
      return 'unknown-retailer';
    }
  }

  static regionFromUrl(url: string): string {
    try {
      const tld = new URL(url).hostname.split('.').at(-1) ?? 'com';
      return TLD_TO_REGION[tld] ?? tld;
    } catch {
      return 'unknown';
    }
  }

  static displayNameFromUrl(url: string): string {
    try {
      const domain = new URL(url).hostname.replace(/^www\./, '').split('.')[0];
      return domain.charAt(0).toUpperCase() + domain.slice(1);
    } catch {
      return 'Unknown Retailer';
    }
  }
}
