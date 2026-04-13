#!/usr/bin/env ts-node
/**
 * Bulk test: discover --validate-only + optional crawl for every retailer YAML.
 *
 * Usage:
 *   ts-node scripts/bulk-test.ts              # discover validation only
 *   ts-node scripts/bulk-test.ts --crawl      # discover + crawl enabled retailers
 *   ts-node scripts/bulk-test.ts --only <id>  # single retailer
 */

import { spawnSync } from 'child_process';
import { readdirSync, readFileSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import * as jsYaml from 'js-yaml';

// ─── Strip ANSI escape codes ─────────────────────────────────────────────────
const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');

// ─── Types ───────────────────────────────────────────────────────────────────

interface RetailerYaml {
  retailer_id: string;
  display_name: string;
  strategy: string;
  enabled: boolean;
  discover_skip?: boolean;  // true = blocked/not-extractable; exclude from pass-rate denominator
  regions: Record<string, { catalog_url: string; api_endpoint?: string }>;
}

interface DiscoverResult {
  retailerId: string;
  enabled: boolean;
  existingStrategy: string;
  url: string;
  detectedStrategy: string;
  confidence: number;
  flyerLinksSelector: string;
  flyerLinksMatches: number;
  selectorPass: boolean;
  gtVerdict: 'PASS' | 'WARN' | 'FAIL' | 'NEW' | 'SKIP';  // SKIP = discover_skip:true; excluded from stats
  durationSec: number;
  error?: string;
}

interface CrawlResult {
  retailerId: string;
  strategy: string;
  downloaded: number;
  skipped: number;
  failed: number;
  durationSec: number;
  timedOut: boolean;
  exitCode: number;
  error?: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const ROOT = resolve(__dirname, '..');

function loadRetailers(onlyId?: string): RetailerYaml[] {
  const files = readdirSync(join(ROOT, 'retailers'))
    .filter(f => f.endsWith('.yaml') && !f.includes('backup'))
    .sort();

  return files.flatMap(f => {
    try {
      const cfg = jsYaml.load(readFileSync(join(ROOT, 'retailers', f), 'utf-8')) as RetailerYaml;
      if (!cfg?.retailer_id || !cfg?.regions) return [];
      if (onlyId && cfg.retailer_id !== onlyId) return [];
      return [cfg];
    } catch {
      return [];
    }
  });
}

function firstCatalogUrl(cfg: RetailerYaml): string | undefined {
  return Object.values(cfg.regions ?? {})[0]?.catalog_url;
}

function sleepMs(ms: number): void {
  // Synchronous sleep — lets Chromium child processes fully clean up between runs
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Resolved once at startup — avoids shell wrappers (.cmd on Windows) that break spawnSync timeout
const TS_NODE_BIN: string = (() => {
  try { return require.resolve('ts-node/dist/bin'); } catch { return ''; }
})();

function runDiscover(url: string, retailerId: string): { stdout: string; durationSec: number; exitCode: number } {
  const start = Date.now();
  // Use node directly (no shell wrapper) so the 120s timeout fires reliably on all platforms.
  // shell:true wraps in cmd.exe on Windows which survives SIGTERM, causing 40-min hangs.
  const result = spawnSync(
    process.execPath,
    [TS_NODE_BIN, '--transpile-only', 'src/cli/discover.ts', url, '--validate-only', '--retailer', retailerId],
    { cwd: ROOT, timeout: 120_000, maxBuffer: 10 * 1024 * 1024, encoding: 'utf-8' },
  );
  // Brief pause so Chromium child processes fully clean up before the next spawn
  sleepMs(2000);
  return {
    stdout: (result.stdout ?? '') + (result.stderr ?? ''),
    durationSec: (Date.now() - start) / 1000,
    exitCode: result.status ?? (result.error ? 1 : 0),
  };
}

function runCrawl(retailerId: string): { stdout: string; durationSec: number; exitCode: number } {
  const start = Date.now();
  const result = spawnSync(
    process.execPath,
    [TS_NODE_BIN, '--transpile-only', 'src/app/main.ts', 'crawl', retailerId],
    { cwd: ROOT, timeout: 180_000, maxBuffer: 10 * 1024 * 1024, encoding: 'utf-8' },
  );
  return {
    stdout: (result.stdout ?? '') + (result.stderr ?? ''),
    durationSec: (Date.now() - start) / 1000,
    exitCode: result.status ?? (result.error ? 1 : 0),
  };
}

function parseDiscoverOutput(raw: string, existingStrategy: string): Omit<DiscoverResult, 'retailerId' | 'enabled' | 'existingStrategy' | 'url' | 'durationSec' | 'error'> {
  const text = stripAnsi(raw);

  const stratMatch = text.match(/Recommended:\s+(\S+)\s+confidence:\s+(\d+)%/);
  const detectedStrategy = stratMatch?.[1] ?? 'unknown';
  const confidence = stratMatch ? parseInt(stratMatch[2], 10) : 0;

  // flyer_links line: "✅ flyer_links    a[href*=...] (N matches) → ..."
  // or               "❌ flyer_links    a[href*=...] (0 matches)"
  const selPassMatch = text.match(/✅[^✅✅]*?flyer_links\s+(.+?)\s+\((\d+) matches\)/);
  const selFailMatch = text.match(/❌[^❌]*?flyer_links/);
  const flyerLinksSelector = selPassMatch?.[1]?.trim() ?? (selFailMatch ? '(no match)' : '—');
  const flyerLinksMatches = selPassMatch ? parseInt(selPassMatch[2], 10) : 0;
  const selectorPass = flyerLinksMatches > 0;

  const gtMatch = text.match(/(✅ PASS|⚠\s+WARN|❌ FAIL)/);
  let gtVerdict: DiscoverResult['gtVerdict'] = 'NEW';
  if (gtMatch) {
    const v = gtMatch[1];
    if (v.includes('PASS')) gtVerdict = 'PASS';
    else if (v.includes('WARN')) gtVerdict = 'WARN';
    else gtVerdict = 'FAIL';
  }

  return { detectedStrategy, confidence, flyerLinksSelector, flyerLinksMatches, selectorPass, gtVerdict };
}

function parseCrawlOutput(raw: string): { downloaded: number; skipped: number; failed: number } {
  const text = stripAnsi(raw);
  const m = text.match(/Done\s+[—–-]+\s+(\d+)\s+downloaded,\s+(\d+)\s+skipped.*?,\s+(\d+)\s+failed/i);
  return {
    downloaded: m ? parseInt(m[1], 10) : 0,
    skipped: m ? parseInt(m[2], 10) : 0,
    failed: m ? parseInt(m[3], 10) : 0,
  };
}

// ─── Formatting ───────────────────────────────────────────────────────────────

const pad = (s: string | number, n: number, right = false): string => {
  const str = String(s).slice(0, n);
  return right ? str.padStart(n) : str.padEnd(n);
};

function discoverStatusIcon(r: DiscoverResult): string {
  if (r.gtVerdict === 'SKIP') return '⏭️ ';
  if (r.error) return '💥';
  if (r.gtVerdict === 'PASS' && r.selectorPass && r.confidence >= 75) return '✅';
  if (r.gtVerdict === 'PASS' && r.selectorPass) return '🟡';
  if (r.gtVerdict === 'WARN' && r.selectorPass) return '⚠️ ';
  if (r.gtVerdict === 'WARN') return '⚠️ ';
  if (r.gtVerdict === 'NEW' && r.selectorPass && r.confidence >= 50) return '🆕';
  if (r.gtVerdict === 'NEW' && r.confidence < 30) return '🚫';
  return '❌';
}

function crawlStatusIcon(r: CrawlResult): string {
  if (r.timedOut) return '⏱️ ';
  if (r.exitCode !== 0) return '💥';
  if (r.downloaded > 0) return '✅';
  if (r.skipped > 0) return '♻️ ';
  return '⚠️ ';
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const doCrawl = args.includes('--crawl');
  const onlyId = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined;

  const retailers = loadRetailers(onlyId);
  console.log(`\n${'═'.repeat(100)}`);
  console.log(`  BULK TEST — ${retailers.length} retailer(s)${doCrawl ? ' | discover + crawl' : ' | discover validation only'}`);
  console.log(`${'═'.repeat(100)}\n`);

  // ── Phase 1: Discover ──────────────────────────────────────────────────────

  const discoverResults: DiscoverResult[] = [];

  for (const cfg of retailers) {
    const url = firstCatalogUrl(cfg);
    if (!url) {
      console.log(`[SKIP] ${cfg.retailer_id} — no catalog_url`);
      continue;
    }

    // Known-blocked or non-extractable retailers: record SKIP, exclude from stats
    if (cfg.discover_skip) {
      discoverResults.push({
        retailerId: cfg.retailer_id,
        enabled: cfg.enabled,
        existingStrategy: cfg.strategy,
        url,
        detectedStrategy: '—',
        confidence: 0,
        flyerLinksSelector: '—',
        flyerLinksMatches: 0,
        selectorPass: false,
        gtVerdict: 'SKIP',
        durationSec: 0,
      });
      console.log(`[skip]     ${pad(cfg.retailer_id, 30)} blocked/not-extractable — excluded from pass rate`);
      continue;
    }

    process.stdout.write(`[discover] ${pad(cfg.retailer_id, 30)} ${url.slice(0, 50)}…`);

    try {
      const { stdout, durationSec, exitCode } = runDiscover(url, cfg.retailer_id);
      const parsed = parseDiscoverOutput(stdout, cfg.strategy);
      const result: DiscoverResult = {
        retailerId: cfg.retailer_id,
        enabled: cfg.enabled,
        existingStrategy: cfg.strategy,
        url,
        durationSec,
        ...parsed,
      };
      if (exitCode !== 0 && parsed.confidence === 0) {
        result.error = 'process exited non-zero';
      }
      discoverResults.push(result);
      const icon = discoverStatusIcon(result);
      process.stdout.write(` ${icon}  conf=${result.confidence}%  sel=${result.flyerLinksMatches}matches  gt=${result.gtVerdict}  (${result.durationSec.toFixed(1)}s)\n`);
    } catch (e) {
      const result: DiscoverResult = {
        retailerId: cfg.retailer_id,
        enabled: cfg.enabled,
        existingStrategy: cfg.strategy,
        url,
        detectedStrategy: 'error',
        confidence: 0,
        flyerLinksSelector: '',
        flyerLinksMatches: 0,
        selectorPass: false,
        gtVerdict: 'FAIL',
        durationSec: 0,
        error: e instanceof Error ? e.message : String(e),
      };
      discoverResults.push(result);
      process.stdout.write(` 💥  ${result.error}\n`);
    }
  }

  // ── Phase 2: Crawl (enabled only) ─────────────────────────────────────────

  const crawlResults: CrawlResult[] = [];

  if (doCrawl) {
    const enabled = retailers.filter(r => r.enabled);
    console.log(`\n${'─'.repeat(100)}`);
    console.log(`  CRAWL PHASE — ${enabled.length} enabled retailer(s)`);
    console.log(`${'─'.repeat(100)}\n`);

    for (const cfg of enabled) {
      process.stdout.write(`[crawl]    ${pad(cfg.retailer_id, 30)} `);
      const { stdout, durationSec, exitCode } = runCrawl(cfg.retailer_id);
      const timedOut = durationSec >= 178;
      const { downloaded, skipped, failed } = parseCrawlOutput(stdout);
      const result: CrawlResult = {
        retailerId: cfg.retailer_id,
        strategy: cfg.strategy,
        downloaded,
        skipped,
        failed,
        durationSec,
        timedOut,
        exitCode,
        error: exitCode !== 0 ? `exit ${exitCode}` : undefined,
      };
      crawlResults.push(result);
      const icon = crawlStatusIcon(result);
      process.stdout.write(`${icon}  dl=${downloaded}  skip=${skipped}  fail=${failed}  (${durationSec.toFixed(1)}s)\n`);
    }
  }

  // ── Summary Tables ────────────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(110)}`);
  console.log('  DISCOVER RESULTS\n');
  console.log(
    '  ' +
    pad('Retailer', 28) +
    pad('En', 3) +
    pad('GT', 6) +
    pad('Conf', 6) +
    pad('SelMatches', 11) +
    pad('Existing Strategy', 20) +
    pad('Detected Strategy', 20) +
    'Selector',
  );
  console.log('  ' + '─'.repeat(108));

  for (const r of discoverResults) {
    const icon = discoverStatusIcon(r);
    const en = r.enabled ? '✓' : ' ';
    console.log(
      `  ${icon} ` +
      pad(r.retailerId, 26) +
      pad(en, 3) +
      pad(r.gtVerdict, 6) +
      pad(`${r.confidence}%`, 6) +
      pad(String(r.flyerLinksMatches), 11) +
      pad(r.existingStrategy, 20) +
      pad(r.error ? 'ERROR' : r.detectedStrategy, 20) +
      r.flyerLinksSelector.slice(0, 50),
    );
  }

  // Strategies that retrieve content via API/network — flyer_links selector is not used
  const noSelectorStrategies = new Set(['image-api', 'publitas-api', 'hybrid']);
  const needsSelector = (r: DiscoverResult): boolean => !noSelectorStrategies.has(r.existingStrategy);

  const scored   = discoverResults.filter(r => r.gtVerdict !== 'SKIP');
  const dPass    = scored.filter(r => {
    if (r.gtVerdict !== 'PASS' && r.gtVerdict !== 'WARN') return false;
    if (needsSelector(r) && !r.selectorPass) return false;  // selector-based strategies must match
    return true;
  }).length;
  const dNew     = scored.filter(r => r.gtVerdict === 'NEW' && r.selectorPass && r.confidence >= 50).length;
  const dFail    = scored.filter(r => r.gtVerdict === 'FAIL' || r.error).length;
  const dSkip    = discoverResults.filter(r => r.gtVerdict === 'SKIP').length;
  const passRate = scored.length > 0 ? Math.round(((dPass + dNew) / scored.length) * 100) : 0;
  console.log(`\n  Total: ${discoverResults.length} (${dSkip} skipped)  |  ✅ Pass/Warn: ${dPass}  |  🆕 New: ${dNew}  |  ❌ Fail: ${dFail}  |  📊 Pass rate: ${passRate}%`);

  if (crawlResults.length > 0) {
    console.log(`\n${'═'.repeat(90)}`);
    console.log('  CRAWL RESULTS\n');
    console.log('  ' + pad('Retailer', 30) + pad('Strategy', 18) + pad('Downloaded', 12) + pad('Skipped', 10) + pad('Failed', 8) + 'Duration');
    console.log('  ' + '─'.repeat(88));

    for (const r of crawlResults) {
      const icon = crawlStatusIcon(r);
      console.log(
        `  ${icon} ` +
        pad(r.retailerId, 28) +
        pad(r.strategy, 18) +
        pad(String(r.downloaded), 12) +
        pad(String(r.skipped), 10) +
        pad(String(r.failed), 8) +
        `${r.durationSec.toFixed(1)}s${r.timedOut ? ' (TIMEOUT)' : ''}`,
      );
    }

    const cPass = crawlResults.filter(r => r.downloaded > 0 || r.skipped > 0).length;
    const cFail = crawlResults.filter(r => r.exitCode !== 0 || r.timedOut).length;
    console.log(`\n  Total: ${crawlResults.length}  |  ✅ Success: ${cPass}  |  ❌ Failed: ${cFail}`);
  }

  // ── Write JSON report ─────────────────────────────────────────────────────

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const reportPath = join(ROOT, `output/bulk-test-${stamp}.json`);
  try {
    writeFileSync(reportPath, JSON.stringify({ discoverResults, crawlResults }, null, 2), 'utf-8');
    console.log(`\n  Report: ${reportPath}`);
  } catch { /* output dir may not exist yet */ }

  console.log(`\n${'═'.repeat(110)}\n`);
}

main().catch(e => {
  console.error('Fatal:', e);
  process.exit(1);
});
