#!/usr/bin/env ts-node
/**
 * Strategy Auto-Discovery CLI
 * ─────────────────────────────────────────────────────────────────────────────
 * Paste a retailer URL — this tool opens it in a headless browser,
 * analyses network traffic + DOM, scores all 8 strategies, validates
 * CSS selectors live, and writes a ready-to-use retailers/<id>.yaml.
 *
 * Usage:
 *   npm run discover -- <url> [options]
 *
 * Options:
 *   --retailer <id>    Override retailer_id  (default: derived from URL)
 *   --name     <name>  Override display_name (default: derived from domain)
 *   --no-headless      Show browser window while analysing (useful for debug)
 *   --output   <dir>   Output directory      (default: retailers/)
 *
 * Examples:
 *   npm run discover -- https://www.lidl.de/c/online-prospekte/s10005610
 *   npm run discover -- https://www.aldi.de/angebote --retailer aldi-de
 *   npm run discover -- https://www.carrefour.fr/promotions --no-headless
 */

import { writeFileSync, mkdirSync, existsSync, copyFileSync } from 'fs';
import { join, resolve } from 'path';
import { StrategyDetector } from '../discovery/StrategyDetector';
import { YamlGenerator } from '../discovery/YamlGenerator';
import type { DetectionReport, StrategyScore, ValidatedSelector } from '../discovery/discoveryTypes';
import type { DiscoveryOptions } from '../discovery/StrategyDetector';

// ─── Terminal colours (zero external deps) ────────────────────────────────────

const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  red:    '\x1b[31m',
  cyan:   '\x1b[36m',
} as const;

const b = (s: string): string => `${C.bold}${s}${C.reset}`;
const g = (s: string): string => `${C.green}${s}${C.reset}`;
const y = (s: string): string => `${C.yellow}${s}${C.reset}`;
const r = (s: string): string => `${C.red}${s}${C.reset}`;
const c = (s: string): string => `${C.cyan}${s}${C.reset}`;
const d = (s: string): string => `${C.dim}${s}${C.reset}`;

const line = (char = '─', len = 66): string => char.repeat(len);
const out = (msg = ''): void => { process.stdout.write(msg + '\n'); };

function confidenceBar(pct: number): string {
  const filled = Math.round(pct / 5);
  const bar = '█'.repeat(filled) + '░'.repeat(20 - filled);
  const colour = pct >= 75 ? C.green : pct >= 45 ? C.yellow : C.red;
  return `${colour}${bar}${C.reset} ${String(pct).padStart(3)}%`;
}

// ─── Report Rendering ─────────────────────────────────────────────────────────

function renderHeader(url: string, report: DetectionReport, elapsed: string): void {
  out();
  out(b(`┌${'─'.repeat(64)}┐`));
  out(b('│') + `  ${b('Page')}   : ${report.pageTitle.slice(0, 56)}`);
  out(b('│') + `  ${b('URL')}    : ${url.slice(0, 56)}`);
  out(b('│') + `  ${b('Time')}   : ${elapsed}s  │  ${report.totalRequests} requests captured`);
  out(b(`└${'─'.repeat(64)}┘`));
}

function renderNetwork(findings: string[]): void {
  if (findings.length === 0) {
    out(`\n${b('📡 Network')}  ${d('No known providers detected')}`);
    return;
  }
  out(`\n${b('📡 Network Findings')}`);
  for (const f of findings.slice(0, 10)) out(`   → ${f}`);
  if (findings.length > 10) out(`   ${d(`…and ${findings.length - 10} more`)}`);
}

function renderDom(report: DetectionReport): void {
  const dom = report.domFindings;
  const flyerTotal = dom.flyerLinks.reduce((s, l) => s + l.count, 0);
  const pdfTotal   = dom.pdfDirectLinks.reduce((s, l) => s + l.count, 0);

  out(`\n${b('🌐 DOM Analysis')}`);
  out(`   Flyer nav links    : ${flyerTotal > 0 ? g(String(flyerTotal)) : d('0')}`);
  if (dom.flyerLinks.length > 0) {
    out(`   ${d('Best selector      : ' + dom.flyerLinks[0].selector)}`);
    out(`   ${d('Sample href        : ' + (dom.flyerLinks[0].samples[0] ?? 'n/a'))}`);
  }
  out(`   Direct PDF links   : ${pdfTotal > 0 ? g(String(pdfTotal)) : d('0')}`);
  out(`   Image galleries    : ${dom.imageGalleries.length > 0 ? y(String(dom.imageGalleries.length)) : d('0')}`);
  out(`   Lazy loading       : ${dom.lazyLoadDetected ? y('Yes') : d('No')}`);
  out(`   Scroll-depth imgs  : ${dom.scrollDepthImages > 0 ? y(String(dom.scrollDepthImages)) : d('0')}`);
  out(`   iFrames found      : ${dom.iframes.length > 0 ? y(String(dom.iframes.length)) : d('0')}`);
  if (dom.iframes.length > 0) {
    for (const iframe of dom.iframes.slice(0, 2)) {
      out(`   ${d('↳ ' + iframe.src.slice(0, 80))}`);
    }
  }
  if (report.detectedApiEndpoint) {
    out(`   ${g('API endpoint       : ' + report.detectedApiEndpoint.slice(0, 70))}`);
  }
}

function renderScores(scores: StrategyScore[]): void {
  out(`\n${b('📊 Strategy Confidence Scores')}`);
  out(`   ${'Strategy'.padEnd(16)} ${'Confidence'.padEnd(28)}  Signals`);
  out(`   ${line('·', 62)}`);

  for (let i = 0; i < scores.length; i++) {
    const s      = scores[i];
    const marker = i === 0 ? `  ${g('← RECOMMENDED')}` : '';
    out(`   ${c(s.strategy.padEnd(16))} ${confidenceBar(s.confidence)}${marker}`);
    if (i === 0) {
      for (const sig of s.signals.slice(0, 3)) {
        out(`   ${d('   ↳ [' + sig.type + '] ' + sig.detail)}`);
      }
    }
  }
}

function renderSelectors(validated: ValidatedSelector[]): void {
  out(`\n${b('✔  Selector Validation')}`);
  if (validated.length === 0) {
    out(`   ${y('⚠  No selectors validated — review manually')}`);
    return;
  }
  for (const v of validated) {
    const icon   = v.passed ? g('✅') : r('❌');
    const count  = v.passed ? g(`(${v.matchCount} matches)`) : r('(0 matches)');
    const sample = v.sample ? d(`→ "${v.sample.slice(0, 50)}"`) : '';
    out(`   ${icon} ${v.name.padEnd(14)} ${c(v.selector.padEnd(42))} ${count} ${sample}`);
  }
}

function renderRecommendation(report: DetectionReport): void {
  out(`\n${line()}`);
  const colour = report.confidence >= 75 ? C.green : report.confidence >= 45 ? C.yellow : C.red;
  out(
    b('🎯 Recommended: ') +
    `${colour}${report.recommended}${C.reset}` +
    `   confidence: ${colour}${report.confidence}%${C.reset}`,
  );
  if (report.confidence < 50) {
    out(y('   ⚠  Low confidence — review the full report and test manually before enabling.'));
  } else if (report.confidence < 75) {
    out(y('   ℹ  Medium confidence — verify selectors with a test crawl first.'));
  } else {
    out(g('   ✓  High confidence — config written with enabled: false for safety.'));
  }
}

// ─── Argument Parser ──────────────────────────────────────────────────────────

interface CliArgs {
  url: string;
  retailerId?: string;
  displayName?: string;
  noHeadless: boolean;
  outputDir: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args = argv.slice(2);
  const url  = args.find((a) => a.startsWith('http'));

  if (!url) {
    out(r('\nError: no URL provided.\n'));
    out(`Usage:  ${b('npm run discover -- <url>')} [options]\n`);
    out(`Options:`);
    out(`  --retailer <id>    Override retailer_id (e.g. lidl-de)`);
    out(`  --name     <name>  Override display_name (e.g. "Lidl Germany")`);
    out(`  --no-headless      Show browser window during analysis`);
    out(`  --output   <dir>   Output directory (default: retailers/)\n`);
    out(`Examples:`);
    out(`  npm run discover -- https://www.lidl.de/c/online-prospekte/s10005610`);
    out(`  npm run discover -- https://www.aldi.de/angebote --retailer aldi-de`);
    out(`  npm run discover -- https://www.carrefour.fr/promotions --no-headless\n`);
    process.exit(1);
  }

  const get = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    return idx !== -1 ? args[idx + 1] : undefined;
  };

  return {
    url,
    retailerId:  get('--retailer'),
    displayName: get('--name'),
    noHeadless:  args.includes('--no-headless'),
    outputDir:   get('--output') ?? 'retailers',
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = parseArgs(process.argv);

  out(`\n${d('🔍 Launching browser and analysing page…')}`);

  const opts: DiscoveryOptions = {
    headless:    !args.noHeadless,
    retailerId:  args.retailerId,
    displayName: args.displayName,
  };

  const startMs = Date.now();
  let result;

  try {
    result = await new StrategyDetector().detect(args.url, opts);
  } catch (err) {
    out(r(`\n❌ Detection failed: ${err instanceof Error ? err.message : String(err)}`));
    process.exit(1);
  }

  const elapsed  = ((Date.now() - startMs) / 1000).toFixed(1);
  const { report, yaml } = result;

  renderHeader(args.url, report, elapsed);
  renderNetwork(report.networkFindings);
  renderDom(report);
  renderScores(report.strategyScores);
  renderSelectors(report.validatedSelectors);
  renderRecommendation(report);

  // ── Write YAML ─────────────────────────────────────────────────────────────
  const retailerId = args.retailerId ?? YamlGenerator.retailerIdFromUrl(args.url);
  const outputDir  = resolve(process.cwd(), args.outputDir);
  const outputPath = join(outputDir, `${retailerId}.yaml`);

  try {
    if (!existsSync(outputDir)) mkdirSync(outputDir, { recursive: true });

    if (existsSync(outputPath)) {
      const backup = outputPath.replace('.yaml', `.backup-${Date.now()}.yaml`);
      copyFileSync(outputPath, backup);
      out(`\n${y(`⚠  Existing config backed up to: ${backup}`)}`);
    }

    writeFileSync(outputPath, yaml, 'utf8');
    out(`\n${g('✅ Config written:')} ${b(outputPath)}`);
    out(d(`   enabled: false — set to true only after manual verification\n`));
  } catch (err) {
    out(`\n${y('⚠  Could not write YAML file: ')}${err instanceof Error ? err.message : String(err)}`);
    out(`\n${b('Generated YAML:')}\n${line()}`);
    out(yaml);
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `\nFatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exit(1);
});
