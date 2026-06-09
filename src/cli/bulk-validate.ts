#!/usr/bin/env ts-node
/**
 * Bulk Discover & Validate
 * ─────────────────────────────────────────────────────────────────────────────
 * Runs auto-discovery on every testable retailer in retailers/*.yaml (one URL
 * per retailer), writes generated configs to retailers-generated/, and prints
 * a match-score table comparing each against the existing ground-truth config.
 *
 * Retailers with discover_skip: true are skipped — they are known to produce
 * unreliable results due to bot-protection, unusual viewer setups, etc.
 *
 * Usage:
 *   npm run bulk-validate
 *   npm run bulk-validate -- --concurrency 4
 *   npm run bulk-validate -- --min-pct 95
 *   npm run bulk-validate -- --no-headless
 *   npm run bulk-validate -- --retailer lidl   # single retailer only
 *   npm run bulk-validate -- --all             # include discover_skip retailers
 */

import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join, resolve } from 'path';
import { load } from 'js-yaml';
import type { RetailerConfig, RegionConfig } from '../models/types';
import { StrategyDetector } from '../discovery/StrategyDetector';
import { YamlGenerator } from '../discovery/YamlGenerator';
import { GroundTruthValidator } from '../discovery/GroundTruthValidator';
import type { ValidationResult } from '../discovery/GroundTruthValidator';
import type { GeneratedRetailerConfig } from '../discovery/discoveryTypes';

// ─── Terminal colours ─────────────────────────────────────────────────────────

const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  red:    '\x1b[31m',
  cyan:   '\x1b[36m',
} as const;

const b  = (s: string): string => `${C.bold}${s}${C.reset}`;
const g  = (s: string): string => `${C.green}${s}${C.reset}`;
const y  = (s: string): string => `${C.yellow}${s}${C.reset}`;
const r  = (s: string): string => `${C.red}${s}${C.reset}`;
const d  = (s: string): string => `${C.dim}${s}${C.reset}`;
const out = (msg = ''): void => { process.stdout.write(msg + '\n'); };

// ─── Types ────────────────────────────────────────────────────────────────────

interface Job {
  retailerId: string;
  groundTruthFile: string;
  groundTruth: RetailerConfig;
  catalogUrl: string;
}

type JobStatus = 'pass' | 'warn' | 'fail' | 'error' | 'skip';

interface JobResult {
  retailerId: string;
  groundTruthStrategy: string;
  detectedStrategy: string;
  matchPct: number;
  status: JobStatus;
  errorMsg?: string;
  validation?: ValidationResult;
  yamlPath?: string;
}

// ─── Argument Parser ──────────────────────────────────────────────────────────

interface CliArgs {
  concurrency: number;
  minPct: number;
  noHeadless: boolean;
  retailerFilter?: string;
  includeSkipped: boolean;
  outputDir: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args = argv.slice(2);
  const get = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    return idx !== -1 ? args[idx + 1] : undefined;
  };
  return {
    concurrency:     parseInt(get('--concurrency') ?? '3', 10),
    minPct:          parseInt(get('--min-pct') ?? '95', 10),
    noHeadless:      args.includes('--no-headless'),
    retailerFilter:  get('--retailer'),
    includeSkipped:  args.includes('--all'),
    outputDir:       get('--output') ?? 'retailers-generated',
  };
}

// ─── URL selection ────────────────────────────────────────────────────────────

/**
 * Pick the best catalog URL for a retailer.
 * Prefers a region whose code matches the TLD suffix of the retailer_id.
 * Falls back to the first region.
 */
function pickBestUrl(retailerId: string, regions: Readonly<Record<string, RegionConfig>>): string | undefined {
  const entries = Object.entries(regions).filter(([, r]) => r?.catalog_url);
  if (entries.length === 0) return undefined;

  // Try matching retailer_id suffix (e.g. "kaufland-de" → look for "de" region)
  const idParts = retailerId.split('-');
  const suffix  = idParts[idParts.length - 1];
  if (suffix && suffix.length === 2) {
    const match = entries.find(([code]) => code === suffix || code.startsWith(suffix + '_'));
    if (match) return match[1].catalog_url;
  }

  return entries[0][1].catalog_url;
}

// ─── Promise pool ─────────────────────────────────────────────────────────────

async function runPool<T>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  const queue = items.map((item, i) => ({ item, i }));
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (!next) break;
      await fn(next.item, next.i);
    }
  });
  await Promise.all(workers);
}

// ─── Per-retailer discovery ───────────────────────────────────────────────────

async function discoverRetailer(
  job: Job,
  args: CliArgs,
  outputDir: string,
  total: number,
  counter: { n: number },
): Promise<JobResult> {
  const detector  = new StrategyDetector();
  const validator = new GroundTruthValidator();

  const base: Omit<JobResult, 'status'> = {
    retailerId:           job.retailerId,
    groundTruthStrategy:  job.groundTruth.strategy,
    detectedStrategy:     '?',
    matchPct:             0,
  };

  // Per-retailer hard timeout (120 s) — prevents a single hanging browser from
  // blocking the whole pool. Set above the navigation timeout (75 s) + settle (3 s)
  // to allow a full discovery cycle before the hard cut-off fires.
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('Timed out after 120 s')), 120_000),
  );

  try {
    const result = await Promise.race([
      detector.detect(job.catalogUrl, {
        headless:    !args.noHeadless,
        retailerId:  job.groundTruth.retailer_id,
        displayName: job.groundTruth.display_name,
        timeoutMs:   75_000,   // higher than single-retailer default (45s) to
        settleMs:    3_000,    // tolerate slow JS-heavy retailer pages
      }),
      timeout,
    ]);

    const { report, yaml, config: generated } = result;

    // Write generated YAML
    const yamlPath = join(outputDir, job.groundTruthFile);
    writeFileSync(yamlPath, yaml, 'utf8');

    // Validate against ground truth
    const validation = validator.validate(
      report,
      job.groundTruth,
      job.groundTruthFile,
      generated,
    );

    const pct    = validation.matchPct;
    const status = validation.failed > 0 ? 'fail' : pct >= args.minPct ? 'pass' : 'warn';

    const n = ++counter.n;
    const icon = status === 'pass' ? g('✅') : status === 'warn' ? y('⚠ ') : r('❌');
    out(
      `[${String(n).padStart(2)}/${total}] ${icon} ${job.retailerId.padEnd(24)} ` +
      `${String(pct).padStart(3)}%  ` +
      `${job.groundTruth.strategy.padEnd(14)} → ${report.recommended}`,
    );

    return { ...base, detectedStrategy: report.recommended, matchPct: pct, status, validation, yamlPath };

  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const n   = ++counter.n;
    out(`[${String(n).padStart(2)}/${total}] ${r('💥')} ${job.retailerId.padEnd(24)} FAILED: ${msg.slice(0, 60)}`);
    return { ...base, status: 'error', errorMsg: msg };
  }
}

// ─── Report rendering ─────────────────────────────────────────────────────────

function renderSummary(results: JobResult[], skipped: string[], args: CliArgs): void {
  out();
  out(b('─'.repeat(88)));
  out(b('  BULK VALIDATION SUMMARY'));
  out(b('─'.repeat(88)));

  // Sort: worst first (errors, then by ascending matchPct)
  const sorted = [...results].sort((a, b) => {
    if (a.status === 'error' && b.status !== 'error') return -1;
    if (b.status === 'error' && a.status !== 'error') return 1;
    return a.matchPct - b.matchPct;
  });

  out();
  out(
    `  ${'Retailer'.padEnd(26)} ` +
    `${'Expected'.padEnd(16)} ` +
    `${'Detected'.padEnd(16)} ` +
    `${'Match'.padEnd(8)} ` +
    `Verdict`,
  );
  out('  ' + '·'.repeat(84));

  for (const res of sorted) {
    const icon   = res.status === 'pass'  ? g('✅') :
                   res.status === 'warn'  ? y('⚠ ') :
                   res.status === 'error' ? r('💥') : r('❌');
    const pct    = res.status === 'error' ? 'ERROR' : `${res.matchPct}%`;
    const pctStr = res.status === 'error'
      ? r(pct.padEnd(7))
      : res.matchPct >= args.minPct
        ? g(pct.padEnd(7))
        : y(pct.padEnd(7));

    out(
      `  ${icon} ${res.retailerId.padEnd(24)} ` +
      `${res.groundTruthStrategy.padEnd(16)} ` +
      `${res.detectedStrategy.padEnd(16)} ` +
      `${pctStr} `,
    );

    // Show FAIL-level check details inline
    if (res.validation) {
      const fails = res.validation.checks.filter((c) => !c.isMetaCheck && c.status === 'FAIL');
      for (const f of fails) {
        out(`      ${r('↳ FAIL')} ${f.field}: expected "${f.expected.slice(0, 30)}" got "${f.detected.slice(0, 30)}"`);
      }
      const warns = res.validation.checks.filter((c) => !c.isMetaCheck && c.status === 'WARN');
      for (const w of warns) {
        out(`      ${y('↳ WARN')} ${w.field}: ${(w.note ?? w.detected).slice(0, 70)}`);
      }
    }
    if (res.errorMsg) {
      out(`      ${r('↳')} ${res.errorMsg.slice(0, 80)}`);
    }
  }

  out();
  out('  ' + '·'.repeat(84));

  const pass    = results.filter((r) => r.status === 'pass').length;
  const warn    = results.filter((r) => r.status === 'warn').length;
  const fail    = results.filter((r) => r.status === 'fail').length;
  const errors  = results.filter((r) => r.status === 'error').length;
  const total   = results.length;
  const passRate = Math.round((pass / total) * 100);

  out();
  out(`  Total tested:  ${b(String(total))}   (${skipped.length} skipped with discover_skip: true)`);
  out(`  ✅ Pass (≥${args.minPct}%):  ${g(String(pass))}`);
  if (warn   > 0) out(`  ⚠  Warn (<${args.minPct}%):   ${y(String(warn))}`);
  if (fail   > 0) out(`  ❌ Fail:         ${r(String(fail))}`);
  if (errors > 0) out(`  💥 Error:        ${r(String(errors))}`);
  out(`  Pass rate:     ${passRate >= args.minPct ? g(String(passRate) + '%') : y(String(passRate) + '%')}`);

  if (skipped.length > 0) {
    out();
    out(d(`  Skipped (discover_skip: true): ${skipped.join(', ')}`));
  }

  // Write JSON summary to output dir for programmatic use
  const summaryPath = join(resolve(process.cwd(), 'retailers-generated'), 'validation-summary.json');
  try {
    const summaryData = {
      runAt:   new Date().toISOString(),
      minPct:  args.minPct,
      pass, warn, fail, errors, total, passRate,
      results: results.map((res) => ({
        retailerId:           res.retailerId,
        groundTruthStrategy:  res.groundTruthStrategy,
        detectedStrategy:     res.detectedStrategy,
        matchPct:             res.matchPct,
        status:               res.status,
        errorMsg:             res.errorMsg,
        failedFields:         res.validation?.checks
          .filter((c) => !c.isMetaCheck && c.status === 'FAIL')
          .map((c) => c.field),
        warnedFields:         res.validation?.checks
          .filter((c) => !c.isMetaCheck && c.status === 'WARN')
          .map((c) => c.field),
      })),
      skipped,
    };
    writeFileSync(summaryPath, JSON.stringify(summaryData, null, 2), 'utf8');
    out();
    out(d(`  Summary JSON written: ${summaryPath}`));
  } catch { /* non-fatal */ }

  out();
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args       = parseArgs(process.argv);
  const retailersDir = resolve(process.cwd(), 'retailers');
  const outputDir    = resolve(process.cwd(), args.outputDir);

  // Prepare output directory
  if (!existsSync(outputDir)) mkdirSync(outputDir, { recursive: true });

  // Load all retailer configs
  const files = readdirSync(retailersDir)
    .filter((f) => f.endsWith('.yaml') && !f.includes('.backup-'))
    .sort();

  const jobs: Job[]    = [];
  const skipped: string[] = [];

  for (const file of files) {
    try {
      const raw    = readFileSync(join(retailersDir, file), 'utf8');
      const config = load(raw) as RetailerConfig;

      if (!config?.retailer_id || !config?.strategy) continue;

      // Filter to single retailer if requested
      if (args.retailerFilter && config.retailer_id !== args.retailerFilter) continue;

      // Skip known-broken retailers unless --all passed
      if (config.discover_skip && !args.includeSkipped) {
        skipped.push(config.retailer_id);
        continue;
      }

      const catalogUrl = pickBestUrl(config.retailer_id, config.regions);
      if (!catalogUrl) {
        out(`⚠  ${config.retailer_id}: no catalog_url found — skipping`);
        skipped.push(config.retailer_id);
        continue;
      }

      jobs.push({ retailerId: config.retailer_id, groundTruthFile: file, groundTruth: config, catalogUrl });
    } catch {
      out(`⚠  Could not parse ${file} — skipping`);
    }
  }

  if (jobs.length === 0) {
    out(r('\nNo retailers to test. Use --all to include discover_skip retailers.'));
    process.exit(1);
  }

  out();
  out(b(`🔍 Bulk Discovery — ${jobs.length} retailers  (concurrency: ${args.concurrency})  target: ≥${args.minPct}%`));
  out(d(`   Output: ${outputDir}`));
  out(d(`   Skipping: ${skipped.length} retailer(s) with discover_skip: true`));
  out();

  const results: JobResult[] = new Array(jobs.length);
  const counter = { n: 0 };

  await runPool(jobs, args.concurrency, async (job, idx) => {
    results[idx] = await discoverRetailer(job, args, outputDir, jobs.length, counter);
  });

  renderSummary(results, skipped, args);

  // Exit with non-zero if any retailer failed the threshold
  const anyFailed = results.some((r) => r.status === 'fail' || r.status === 'error');
  process.exit(anyFailed ? 1 : 0);
}

main().catch((err: unknown) => {
  process.stderr.write(`\nFatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
