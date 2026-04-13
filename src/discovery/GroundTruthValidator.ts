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
import type { DetectionReport } from './discoveryTypes';

// ─── Types ────────────────────────────────────────────────────────────────────

export type CheckStatus = 'PASS' | 'WARN' | 'FAIL';
export type Verdict = 'PASS' | 'WARN' | 'FAIL' | 'NEW';

export interface ValidationCheck {
  field: string;
  expected: string;
  detected: string;
  status: CheckStatus;
  note?: string;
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
   * Diff the detection report against the ground-truth config.
   * Returns a structured list of checks and an overall verdict.
   */
  validate(
    report: DetectionReport,
    groundTruth: RetailerConfig,
    groundTruthFile: string,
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

    // ── 2. Detection confidence ────────────────────────────────────────────────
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
      });
    }

    // ── Aggregate ─────────────────────────────────────────────────────────────
    const passed = checks.filter((c) => c.status === 'PASS').length;
    const failed = checks.filter((c) => c.status === 'FAIL').length;
    const warned = checks.filter((c) => c.status === 'WARN').length;

    const verdict: Verdict = failed > 0 ? 'FAIL' : warned > 0 ? 'WARN' : 'PASS';

    return { groundTruth, groundTruthFile, checks, passed, failed, warned, verdict };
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
