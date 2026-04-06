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

    const maxRaw = Math.max(...ALL_STRATEGIES.map((s) => acc[s].total), 0.01);

    return ALL_STRATEGIES
      .map((strategy): StrategyScore => ({
        strategy,
        confidence: Math.round(Math.max(0, Math.min(100, (acc[strategy].total / maxRaw) * 100))),
        signals: acc[strategy].signals,
      }))
      .sort((a, b) => b.confidence - a.confidence);
  }
}
