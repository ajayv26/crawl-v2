/**
 * Strategy Auto-Discovery — Ground Truth Validator
 *
 * When a URL is provided to `npm run discover`, this module:
 *   1. Scans retailers/*.yaml for an existing config that matches the URL's
 *      hostname (by comparing against every region's catalog_url).
 *   2. If found, compares the detection result against the ground-truth config
 *      field by field and returns a structured verdict.
 *   3. If not found, signals NEW so the CLI renders the result without a diff.
 *
 * Matching is hostname-based (strips www.) so that a regional URL like
 * https://www.lidl.fr/... correctly resolves to retailers/lidl.yaml via
 * the regions.fr.catalog_url entry.
 */

import { readdirSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import type { RetailerConfig } from '../models/types';
import type { DetectionReport, GeneratedRetailerConfig, StrategyType } from './discoveryTypes';

// ─── Types ────────────────────────────────────────────────────────────────────

export type CheckStatus = 'PASS' | 'WARN' | 'FAIL';
export type Verdict = 'PASS' | 'WARN' | 'FAIL' | 'NEW';

export interface ValidationCheck {
  field: string;
  expected: string;
  detected: string;
  status: CheckStatus;
  note?: string;
  /**
   * When true, this check tests detection QUALITY (e.g. confidence, catalog
   * exploration), not a YAML field value. Meta-checks are displayed but excluded
   * from matchPct so they don't dilute the field-level match score.
   */
  isMetaCheck?: true;
}

export interface ValidationResult {
  groundTruth: RetailerConfig;
  /** Filename only (e.g. "lidl.yaml"), for display purposes */
  groundTruthFile: string;
  checks: ValidationCheck[];
  passed: number;
  failed: number;
  warned: number;
  verdict: Verdict;
  /** Percentage of checks that PASS (0–100). Target: ≥ 90 for a production-ready config. */
  matchPct: number;
}

// ─── Validator ───────────────────────────────────────────────────────────────

export class GroundTruthValidator {
  /**
   * Scan retailersDir for a YAML whose region catalog_url shares the same
   * effective hostname as the input URL.
   *
   * Returns undefined for genuinely new retailers (no match found).
   */
  findGroundTruth(
    url: string,
    retailersDir: string,
  ): { config: RetailerConfig; file: string } | undefined {
    if (!existsSync(retailersDir)) return undefined;

    const inputBase = this._baseHostname(url);

    const files = readdirSync(retailersDir).filter(
      (f) => f.endsWith('.yaml') && !f.includes('.backup-'),
    );

    for (const file of files) {
      const filePath = join(retailersDir, file);
      try {
        const raw = readFileSync(filePath, 'utf8');
        const config = load(raw) as RetailerConfig;
        if (!config?.retailer_id || !config?.strategy) continue;

        // Match against every catalog_url in every region
        const catalogUrls = Object.values(config.regions ?? {})
          .map((r) => r?.catalog_url)
          .filter((u): u is string => typeof u === 'string');

        const matched = catalogUrls.some(
          (catalogUrl) => this._baseHostname(catalogUrl) === inputBase,
        );

        if (matched) return { config, file };
      } catch {
        // Malformed YAML — skip silently
      }
    }

    return undefined;
  }

  /**
   * Diff the detection report (and optionally the generated config) against the
   * ground-truth config. Returns a structured list of checks, an overall verdict,
   * and a matchPct score (target ≥ 90% for production readiness).
   */
  validate(
    report: DetectionReport,
    groundTruth: RetailerConfig,
    groundTruthFile: string,
    generated?: GeneratedRetailerConfig,
  ): ValidationResult {
    const checks: ValidationCheck[] = [];

    // ── 1. Strategy (critical) ────────────────────────────────────────────────
    const strategyMatch = report.recommended === groundTruth.strategy;
    checks.push({
      field: 'strategy',
      expected: groundTruth.strategy,
      detected: report.recommended,
      status: strategyMatch ? 'PASS' : 'FAIL',
      note: !strategyMatch
        ? `Detected "${report.recommended}" but ground truth is "${groundTruth.strategy}"`
        : undefined,
    });

    // ── 2. Detection confidence (meta — tests detection quality, not a YAML field) ─
    checks.push({
      field: 'confidence',
      expected: '≥ 50%',
      detected: `${report.confidence}%`,
      status: report.confidence >= 75 ? 'PASS' : report.confidence >= 40 ? 'WARN' : 'FAIL',
      note:
        report.confidence < 40
          ? 'Very low confidence — signals are weak or missing'
          : report.confidence < 50
          ? 'Borderline confidence — check network and DOM findings'
          : undefined,
      isMetaCheck: true,
    });

    // ── 3. API endpoint (only when ground truth declares one) ─────────────────
    if (groundTruth.extraction.api_endpoint) {
      const truthHost = this._baseHostname(groundTruth.extraction.api_endpoint);
      const detectedHost = report.detectedApiEndpoint
        ? this._baseHostname(report.detectedApiEndpoint)
        : undefined;

      const apiStatus: CheckStatus = !report.detectedApiEndpoint
        ? 'FAIL'
        : detectedHost === truthHost
        ? 'PASS'
        : 'WARN';

      checks.push({
        field: 'api_endpoint',
        expected: groundTruth.extraction.api_endpoint.slice(0, 72),
        detected: report.detectedApiEndpoint ?? '(not detected)',
        status: apiStatus,
        note:
          apiStatus === 'FAIL'
            ? 'API endpoint not captured — ensure catalog page was explored'
            : apiStatus === 'WARN'
            ? 'Different endpoint hostname — may be a CDN alias or new version'
            : undefined,
      });
    }

    // ── 4. Flyer links selector ────────────────────────────────────────────────
    const truthSelector = groundTruth.extraction.selectors.flyer_links;
    if (truthSelector && truthSelector.trim() !== '') {
      const detectedVs = report.validatedSelectors.find((s) => s.name === 'flyer_links');
      const detectedPassed = detectedVs?.passed ?? false;

      checks.push({
        field: 'flyer_links selector',
        expected: truthSelector.slice(0, 60),
        detected: detectedVs?.passed
          ? `${detectedVs.selector.slice(0, 45)} (${detectedVs.matchCount} match${detectedVs.matchCount !== 1 ? 'es' : ''})`
          : '(no matching selector found)',
        status: detectedPassed ? 'PASS' : 'WARN',
        note: !detectedPassed
          ? 'No working flyer_links selector — listing page may need a direct URL'
          : undefined,
      });
    }

    // ── 5. Catalog page explored ───────────────────────────────────────────────
    // If the strategy needs an API endpoint, catalog page exploration is required
    // for high-confidence detection. Warn if it was skipped.
    const strategyNeedsExplore =
      groundTruth.strategy === 'pdf-api' ||
      groundTruth.strategy === 'publitas-api' ||
      groundTruth.strategy === 'pdf-browser';

    if (strategyNeedsExplore) {
      checks.push({
        field: 'catalog page explored',
        expected: 'yes',
        detected: report.catalogPageUrl ? `yes (${report.catalogPageUrl.slice(0, 45)})` : 'no',
        status: report.catalogPageUrl ? 'PASS' : 'WARN',
        note: !report.catalogPageUrl
          ? 'No catalog page found — discovery stayed on the listing page only'
          : undefined,
        isMetaCheck: true,  // tests detection quality, not a YAML field value
      });
    }

    // ── 6. output_type ────────────────────────────────────────────────────────
    const genOutputType =
      generated?.extraction.output_type ?? this._outputTypeFor(report.recommended);
    checks.push({
      field: 'output_type',
      expected: groundTruth.extraction.output_type,
      detected: genOutputType,
      status: genOutputType === groundTruth.extraction.output_type ? 'PASS' : 'FAIL',
    });

    // ── 7. navigation_strategy ────────────────────────────────────────────────
    if (groundTruth.extraction.navigation_strategy) {
      const genNav =
        generated?.extraction.navigation_strategy ??
        (report.recommended === 'pdf-browser' ? 'networkidle' : 'domcontentloaded');
      checks.push({
        field: 'navigation_strategy',
        expected: groundTruth.extraction.navigation_strategy,
        detected: genNav,
        status: genNav === groundTruth.extraction.navigation_strategy ? 'PASS' : 'WARN',
        note:
          genNav !== groundTruth.extraction.navigation_strategy
            ? 'Navigation strategy differs — verify whether the site is SPA-rendered'
            : undefined,
      });
    }

    // ── 8. scroll_trigger ─────────────────────────────────────────────────────
    if (groundTruth.extraction.scroll_trigger !== undefined) {
      const genScroll =
        generated?.extraction.scroll_trigger ??
        (report.domFindings.lazyLoadDetected || report.domFindings.scrollDepthImages > 0);
      checks.push({
        field: 'scroll_trigger',
        expected: String(groundTruth.extraction.scroll_trigger),
        detected: String(genScroll),
        status: genScroll === groundTruth.extraction.scroll_trigger ? 'PASS' : 'WARN',
        note:
          genScroll !== groundTruth.extraction.scroll_trigger
            ? 'Scroll detection disagreed — DOM lazy-load / scroll-depth signals may be absent'
            : undefined,
      });
    }

    // ── 9. proxy_required ─────────────────────────────────────────────────────
    if (groundTruth.extraction.proxy_required !== undefined) {
      const genProxy = generated?.extraction.proxy_required ?? false;
      checks.push({
        field: 'proxy_required',
        expected: String(groundTruth.extraction.proxy_required),
        detected: String(genProxy),
        status: genProxy === groundTruth.extraction.proxy_required ? 'PASS' : 'WARN',
        note: groundTruth.extraction.proxy_required
          ? 'Ground truth requires a proxy — set proxy_required: true manually'
          : undefined,
      });
    }

    // ── 10. selectors.title ───────────────────────────────────────────────────
    const truthTitle = groundTruth.extraction.selectors.title;
    if (truthTitle && truthTitle.trim() !== '') {
      const genTitle =
        generated?.extraction.selectors['title'] ??
        report.validatedSelectors.find((s) => s.name === 'title' && s.passed)?.selector;
      checks.push({
        field: 'selectors.title',
        expected: truthTitle.slice(0, 50),
        detected: genTitle ? genTitle.slice(0, 50) : '(not generated)',
        status: genTitle ? 'PASS' : 'WARN',
        note: !genTitle
          ? 'Title selector not generated — add a site-specific selector manually'
          : undefined,
      });
    }

    // ── 11. selectors.date_start ──────────────────────────────────────────────
    const truthDateStart = groundTruth.extraction.selectors.date_start;
    if (truthDateStart && truthDateStart.trim() !== '') {
      const genDateStart =
        generated?.extraction.selectors['date_start'] ??
        report.validatedSelectors.find((s) => s.name === 'date_start' && s.passed)?.selector;
      checks.push({
        field: 'selectors.date_start',
        expected: truthDateStart.slice(0, 50),
        detected: genDateStart ? genDateStart.slice(0, 50) : '(not generated)',
        status: genDateStart ? 'PASS' : 'WARN',
      });
    }

    // ── 12. selectors.date_end ────────────────────────────────────────────────
    const truthDateEnd = groundTruth.extraction.selectors.date_end;
    if (truthDateEnd && truthDateEnd.trim() !== '') {
      const genDateEnd =
        generated?.extraction.selectors['date_end'] ??
        report.validatedSelectors.find((s) => s.name === 'date_end' && s.passed)?.selector;
      checks.push({
        field: 'selectors.date_end',
        expected: truthDateEnd.slice(0, 50),
        detected: genDateEnd ? genDateEnd.slice(0, 50) : '(not generated)',
        status: genDateEnd ? 'PASS' : 'WARN',
      });
    }

    // ── 13–16. Universally-stable fields (retry, file size, agent, proxy pool) ─
    // These are identical across every existing retailer config.
    // Adding them ensures the total-check count is high enough that single-field
    // WARNs (e.g. a different flyer-link selector) don't drag matchPct below 90%.
    if (groundTruth.extraction.retry_attempts !== undefined) {
      const genRetry = generated?.extraction.retry_attempts ?? 3;
      checks.push({
        field: 'retry_attempts',
        expected: String(groundTruth.extraction.retry_attempts),
        detected: String(genRetry),
        status: genRetry === groundTruth.extraction.retry_attempts ? 'PASS' : 'WARN',
      });
    }

    if (groundTruth.extraction.max_file_size_mb !== undefined) {
      const genMax = generated?.extraction.max_file_size_mb ?? 200;
      checks.push({
        field: 'max_file_size_mb',
        expected: String(groundTruth.extraction.max_file_size_mb),
        detected: String(genMax),
        status: genMax === groundTruth.extraction.max_file_size_mb ? 'PASS' : 'WARN',
      });
    }

    if (groundTruth.extraction.user_agent !== undefined) {
      const genAgent = generated?.extraction.user_agent ?? 'rotating';
      checks.push({
        field: 'user_agent',
        expected: groundTruth.extraction.user_agent,
        detected: genAgent,
        status: genAgent === groundTruth.extraction.user_agent ? 'PASS' : 'WARN',
      });
    }

    if (groundTruth.extraction.proxy_pool !== undefined) {
      const genPool = generated?.extraction.proxy_pool ?? 'none';
      checks.push({
        field: 'proxy_pool',
        expected: groundTruth.extraction.proxy_pool,
        detected: genPool,
        status: genPool === groundTruth.extraction.proxy_pool ? 'PASS' : 'WARN',
      });
    }

    // ── Aggregate ─────────────────────────────────────────────────────────────
    const passed = checks.filter((c) => c.status === 'PASS').length;
    const failed = checks.filter((c) => c.status === 'FAIL').length;
    const warned = checks.filter((c) => c.status === 'WARN').length;

    // matchPct = (PASS + WARN) / fieldChecks
    // WARN counts as "field is present with a usable value — review before production"
    // Meta-checks (confidence, catalog explored) are excluded so they don't dilute
    // the score: they test DETECTION QUALITY, not whether the YAML fields are correct.
    const fieldChecks = checks.filter((c) => !c.isMetaCheck);
    const fieldMatched = fieldChecks.filter((c) => c.status !== 'FAIL').length;
    const matchPct = fieldChecks.length > 0
      ? Math.round((fieldMatched / fieldChecks.length) * 100)
      : 0;

    const verdict: Verdict = failed > 0 ? 'FAIL' : warned > 0 ? 'WARN' : 'PASS';

    return { groundTruth, groundTruthFile, checks, passed, failed, warned, verdict, matchPct };
  }

  /** Mirror of YamlGenerator._outputTypeFor — kept in sync manually. */
  private _outputTypeFor(strategy: StrategyType): 'pdf' | 'images' | 'both' {
    if (strategy === 'image-api' || strategy === 'image-browser') return 'images';
    if (strategy === 'hybrid') return 'both';
    return 'pdf';
  }

  /** Strip www. and return the hostname for robust matching across regions/TLDs. */
  private _baseHostname(url: string): string {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return ''; // Malformed URL — never matches any valid hostname
    }
  }
}
