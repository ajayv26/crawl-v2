/**
 * Strategy Auto-Discovery — Strategy Scorer
 *
 * Accumulates all DetectionSignals into per-strategy weighted scores,
 * then normalises them to 0–100 confidence values.
 *
 * Cross-boosts:
 *   - Strong pdf-api / publitas-api signals also weakly lift hybrid
 *   - Strong browser signals give a tiny lift to pdf-print (last resort)
 *   - image-api lift also slightly promotes image-browser (degraded fallback)
 */

import type { DetectionSignal, StrategyScore, StrategyType } from './discoveryTypes';

const ALL_STRATEGIES: StrategyType[] = [
  'pdf-api',
  'pdf-browser',
  'image-api',
  'image-browser',
  'pdf-print',
  'publitas-api',
  'hybrid',
];

/** Baseline offsets before any signals. Negative = penalise last-resort strategies. */
const BASELINES: Record<StrategyType, number> = {
  'pdf-api':       0.00,
  'pdf-browser':   0.00,
  'image-api':     0.00,
  'image-browser': 0.00,
  'pdf-print':    -0.15,
  'publitas-api':  0.00,
  'hybrid':        0.04,
};

type Acc = { total: number; signals: DetectionSignal[] };

export class StrategyScorer {
  score(signals: DetectionSignal[]): StrategyScore[] {
    const acc = Object.fromEntries(
      ALL_STRATEGIES.map((s) => [s, { total: BASELINES[s], signals: [] as DetectionSignal[] }]),
    ) as Record<StrategyType, Acc>;

    for (const signal of signals) {
      acc[signal.strategy].total += signal.weight;
      acc[signal.strategy].signals.push(signal);

      // Cross-boosts
      if ((signal.strategy === 'pdf-api' || signal.strategy === 'publitas-api') && signal.weight >= 0.8) {
        acc['hybrid'].total += signal.weight * 0.40;
      }
      if ((signal.strategy === 'pdf-browser' || signal.strategy === 'image-browser') && signal.weight >= 0.7) {
        acc['pdf-print'].total += 0.08;
      }
      if (signal.strategy === 'image-api' && signal.weight >= 0.7) {
        acc['image-browser'].total += signal.weight * 0.20;
      }
    }

    // ── iPaper upgrade: pdf-browser wins when a PDF download button is present ──
    // When iPaper is detected via network (image-api) but the DOM also contains
    // a PDF download button (#modDownloadPdfBtn / #modDownloadPdfListBtn), the
    // pdf-browser strategy is strictly better — it downloads the actual PDF
    // instead of scraping individual page images.
    // The signals.ts note already documents this: "check DOM for #modDownloadPdfBtn
    // to upgrade to pdf-browser". Here we act on it.
    // ── iPaper upgrade: pdf-browser wins when a download button is found ────────
    // iPaper network signals alone → image-api at 100%.
    // But if a PDF download button was found on the viewer page (weight ≥ 0.80
    // from either #modDownloadPdfBtn fingerprint OR DownloadDetector heuristics),
    // downloading the PDF directly is strictly better than scraping page images.
    // Apply this whenever any strong pdf-browser signal co-exists with iPaper.
    const hasiPaperImageApi = acc['image-api'].signals.some(
      (s) => s.detail.toLowerCase().includes('ipaper'),
    );
    const hasStrongPdfBrowserSignal = acc['pdf-browser'].signals.some(
      (s) => s.weight >= 0.80,
    );
    if (hasiPaperImageApi && hasStrongPdfBrowserSignal) {
      acc['pdf-browser'].total += 1.8;  // push pdf-browser well above saturation
      acc['image-api'].total   *= 0.35; // suppress image-api to a secondary option
    }

    // Absolute confidence: 2.5 accumulated raw weight = 100%.
    // Rationale: a single strong provider match (~0.96) gives ~38%; a provider
    // match + corroborating content signal (~0.90) gives ~74%; three strong
    // signals saturate at 100%. This prevents a single weak signal (0.35) from
    // reporting a misleading 100% confidence.
    const SATURATION_POINT = 2.5;

    return ALL_STRATEGIES
      .map((strategy): StrategyScore => ({
        strategy,
        confidence: Math.round(Math.min(100, Math.max(0, (acc[strategy].total / SATURATION_POINT) * 100))),
        signals: acc[strategy].signals,
      }))
      .sort((a, b) => b.confidence - a.confidence);
  }
}
