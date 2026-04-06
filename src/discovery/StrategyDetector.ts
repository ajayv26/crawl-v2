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
import type { Browser, Page } from 'playwright';
import { NetworkAnalyzer } from './NetworkAnalyzer';
import { DomAnalyzer } from './DomAnalyzer';
import { StrategyScorer } from './StrategyScorer';
import { SelectorValidator } from './SelectorValidator';
import { YamlGenerator } from './YamlGenerator';
import type { DetectionReport, DetectionSignal, GeneratedRetailerConfig } from './discoveryTypes';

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

      const context = await browser.newContext({
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
          'AppleWebKit/537.36 (KHTML, like Gecko) ' +
          'Chrome/124.0.0.0 Safari/537.36',
        extraHTTPHeaders: {
          'Accept-Language': 'en-US,en;q=0.9',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        viewport: { width: 1440, height: 900 },
      });

      page = await context.newPage();

      // ── Step 1: Attach network monitor BEFORE navigation ──────────────────
      this._network.attach(page);

      // ── Step 2: Navigate ──────────────────────────────────────────────────
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      await page.waitForTimeout(settleMs);

      // ── Step 3: DOM analysis (includes scroll) ────────────────────────────
      const domResult = await this._dom.analyse(page);

      // ── Step 4: Network analysis ──────────────────────────────────────────
      const networkResult = this._network.analyse();

      // ── Step 5: Score strategies ──────────────────────────────────────────
      const allSignals: DetectionSignal[] = [...networkResult.signals, ...domResult.signals];
      const strategyScores = this._scorer.score(allSignals);
      const topScore = strategyScores[0];

      // ── Step 6: Validate CSS selectors live ───────────────────────────────
      const bestFlyerSelector = domResult.findings.flyerLinks[0]?.selector;
      const validatedSelectors = await this._validator.validate(page, bestFlyerSelector);

      // ── Step 7: Build report ──────────────────────────────────────────────
      const detectedApiEndpoint =
        this._network.findApiEndpoint(topScore.strategy) ??
        this._network.findApiEndpoint('pdf-api') ??
        this._network.findApiEndpoint('publitas-api');

      const report: DetectionReport = {
        url,
        pageTitle: domResult.findings.pageTitle,
        analyzedAt: new Date().toISOString(),
        totalRequests: this._network.capturedRequests.length,
        networkFindings: networkResult.findings,
        domFindings: domResult.findings,
        strategyScores,
        recommended: topScore.strategy,
        confidence: topScore.confidence,
        validatedSelectors,
        detectedApiEndpoint,
      };

      // ── Step 8: Generate YAML ─────────────────────────────────────────────
      const { yaml, config } = this._yaml.generate(url, report, retailerId, displayName);

      return { report, yaml, config };
    } finally {
      await page?.close().catch(() => undefined);
      await browser?.close().catch(() => undefined);
    }
  }
}
