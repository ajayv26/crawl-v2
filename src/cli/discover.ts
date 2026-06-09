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

import { writeFileSync, mkdirSync, existsSync, copyFileSync, readdirSync, unlinkSync } from 'fs';
import { join, resolve } from 'path';
import { StrategyDetector } from '../discovery/StrategyDetector';
import { YamlGenerator } from '../discovery/YamlGenerator';
import { GroundTruthValidator } from '../discovery/GroundTruthValidator';
import type { DetectionReport, StrategyScore, ValidatedSelector } from '../discovery/discoveryTypes';
import type { DiscoveryOptions } from '../discovery/StrategyDetector';
import type { ValidationResult } from '../discovery/GroundTruthValidator';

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
  if (report.catalogPageUrl) {
    out(`   ${c('Explored catalog   :')} ${d(report.catalogPageUrl.slice(0, 70))}`);
  }
  if (report.detectedApiEndpoint) {
    out(`   ${g('API endpoint       : ' + report.detectedApiEndpoint.slice(0, 70))}`);
  }
}

function renderDownloads(report: DetectionReport): void {
  const downloads = report.downloadFindings;
  if (!downloads || (downloads.downloadButtons.length === 0 && downloads.dynamicPdfs.length === 0)) {
    return; // Don't show section if nothing found
  }

  out(`\n${b('📱 Download Detection')}`);
  
  if (downloads.downloadButtons.length > 0) {
    out(`   ${g('✅')} Download buttons found: ${g(String(downloads.downloadButtons.length))} candidate(s)`);
    for (const btn of downloads.downloadButtons.slice(0, 3)) {
      const selector = btn.selector.length > 40 ? btn.selector.slice(0, 37) + '…' : btn.selector;
      const confBar = confidenceBar(Math.round(btn.confidence * 100));
      const text = btn.text ? `"${btn.text.slice(0, 30)}"` : '(no text)';
      out(`      ${d('↳')} ${selector} ${text}`);
      out(`         ${confBar} — ${d(btn.reason)}`);
    }
  }

  if (downloads.dynamicPdfs.length > 0) {
    out(`   ${g('✅')} Dynamic PDF requests: ${g(String(downloads.dynamicPdfs.length))} capture(s)`);
    for (const pdf of downloads.dynamicPdfs.slice(0, 2)) {
      let pathDisplay = pdf.url.slice(0, 50);
      try {
        const parsed = new URL(pdf.url);
        const path = parsed.pathname + (parsed.search ? parsed.search.slice(0, 20) : '');
        pathDisplay = path.length > 50 ? path.slice(0, 47) + '…' : path;
      } catch { /* malformed URL — show raw */ }
      const confBar = confidenceBar(Math.round(pdf.confidence * 100));
      out(`      ${d('↳')} ${pathDisplay}`);
      out(`         ${confBar} — ${d(pdf.reason)}`);
    }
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

function renderValidation(v: ValidationResult): void {
  const verdictColour = v.verdict === 'PASS' ? C.green : v.verdict === 'WARN' ? C.yellow : C.red;
  const verdictIcon   = v.verdict === 'PASS' ? '✅ PASS' : v.verdict === 'WARN' ? '⚠  WARN' : '❌ FAIL';

  out(`\n${b('🔬 Validation vs Ground Truth')}  ${d(`← ${v.groundTruthFile}`)}`);
  out(`   ${'Field'.padEnd(26)} ${'Expected'.padEnd(36)} Detected`);
  out(`   ${line('·', 90)}`);

  for (const check of v.checks) {
    const icon     = check.status === 'PASS' ? g('✔') : check.status === 'WARN' ? y('~') : r('✘');
    const metaTag  = check.isMetaCheck ? d(' [meta]') : '';
    const label    = check.status === 'PASS' ? g(check.field.padEnd(26)) : check.status === 'WARN' ? y(check.field.padEnd(26)) : r(check.field.padEnd(26));
    const expected = d(check.expected.slice(0, 34).padEnd(36));
    const detected = c(check.detected.slice(0, 56));
    out(`   ${icon} ${label}${metaTag} ${expected} ${detected}`);
    if (check.note) {
      out(`     ${d('↳ ' + check.note)}`);
    }
  }

  // ── Match score bar ────────────────────────────────────────────────────────
  // matchPct = (PASS + WARN) / field-checks  [meta-checks excluded]
  // WARN = "field is present with a usable value — review before enabling"
  // FAIL = "field value is wrong — must be fixed before enabling"
  const pct = v.matchPct;
  const fieldCheckCount = v.checks.filter((c) => !c.isMetaCheck).length;
  const fieldMatched    = v.checks.filter((c) => !c.isMetaCheck && c.status !== 'FAIL').length;
  const pctColour = pct >= 90 ? C.green : pct >= 70 ? C.yellow : C.red;
  out(`\n   ${b('Field Match Score')}   ${confidenceBar(pct)}  ${pctColour}${pct >= 90 ? '✅ ≥ 90% target' : pct >= 70 ? '⚠  below 90% target' : '❌ well below 90% target'}${C.reset}`);
  out(`   ${d(`${fieldMatched}/${fieldCheckCount} YAML fields usable`)}  (PASS: ${g(String(v.passed))} · WARN: ${v.warned > 0 ? y(String(v.warned)) : d('0')} · FAIL: ${v.failed > 0 ? r(String(v.failed)) : d('0')})`);
  out(`\n   ${verdictColour}${b(verdictIcon)}${C.reset}`);

  if (v.verdict === 'FAIL') {
    out(`\n   ${r(b('Action required:'))} Detection diverges from ground truth.`);
    out(`   ${d('  → Check signals.ts for missing provider patterns or DOM fingerprints.')}`);
    out(`   ${d('  → Run with --no-headless to inspect the page directly.')}`);
  } else if (v.verdict === 'WARN') {
    out(`\n   ${y('Minor differences detected')} — strategy is correct, review flagged fields before enabling.`);
  } else {
    out(`\n   ${g('Detection matches ground truth — config is ready to review.')}`);
  }
}

// ─── Argument Parser ──────────────────────────────────────────────────────────

interface CliArgs {
  url: string;
  retailerId?: string;
  displayName?: string;
  noHeadless: boolean;
  outputDir: string;
  /** Skip YAML write — only show detection + validation report */
  validateOnly: boolean;
  /** Path to write raw DetectionReport as JSON (for CI / programmatic use) */
  jsonOut?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args = argv.slice(2);
  const url  = args.find((a) => a.startsWith('http'));

  if (!url) {
    out(r('\nError: no URL provided.\n'));
    out(`Usage:  ${b('npm run discover -- <url>')} [options]\n`);
    out(`Options:`);
    out(`  --retailer      <id>    Override retailer_id (e.g. lidl-de)`);
    out(`  --name          <name>  Override display_name (e.g. "Lidl Germany")`);
    out(`  --no-headless           Show browser window during analysis`);
    out(`  --output        <dir>   Output directory (default: retailers/)`);
    out(`  --validate-only         Show report + validation without writing YAML`);
    out(`  --json          <file>  Also write raw DetectionReport as JSON\n`);
    out(`Examples:`);
    out(`  npm run discover -- https://www.lidl.de/c/online-prospekte/s10005610`);
    out(`  npm run discover -- https://www.aldi.de/angebote --retailer aldi-de`);
    out(`  npm run discover -- https://www.rewe.de --validate-only`);
    out(`  npm run discover -- https://www.netto.de --json netto-report.json\n`);
    process.exit(1);
  }

  const get = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    return idx !== -1 ? args[idx + 1] : undefined;
  };

  return {
    url,
    retailerId:   get('--retailer'),
    displayName:  get('--name'),
    noHeadless:   args.includes('--no-headless'),
    outputDir:    get('--output') ?? 'retailers',
    validateOnly: args.includes('--validate-only'),
    jsonOut:      get('--json'),
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

// Hard process timeout — ensures discover always exits within 90s even if
// Playwright hangs. This keeps bulk-test spawnSync from blocking indefinitely
// on Windows where pipe-inheriting grandchild processes (Chromium) prevent
// the outer spawnSync timeout from firing cleanly.
const _hardTimeout = setTimeout(() => {
  process.stderr.write('\n[TIMEOUT] Discovery exceeded 90s — forcing exit\n');
  process.exit(1);
}, 90_000);
_hardTimeout.unref(); // don't prevent normal exit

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
  const { report, yaml, config: generatedConfig } = result;

  // ── Validate against existing YAML if one exists for this URL's domain ──────
  const retailerId  = args.retailerId ?? YamlGenerator.retailerIdFromUrl(args.url);
  const outputDir   = resolve(process.cwd(), args.outputDir);
  const outputPath  = join(outputDir, `${retailerId}.yaml`);
  const gtValidator = new GroundTruthValidator();
  const groundTruth = gtValidator.findGroundTruth(args.url, outputDir);
  const validation: ValidationResult | undefined = groundTruth
    ? gtValidator.validate(report, groundTruth.config, groundTruth.file, generatedConfig)
    : undefined;

  renderHeader(args.url, report, elapsed);
  renderNetwork(report.networkFindings);
  renderDom(report);
  renderDownloads(report);
  renderScores(report.strategyScores);
  renderSelectors(report.validatedSelectors);
  renderRecommendation(report);

  if (validation) {
    renderValidation(validation);
  } else {
    out(`\n${d('ℹ  No existing config found for this domain — treating as new retailer.')}`);
  }

  // ── Write JSON report (--json flag) ──────────────────────────────────────
  if (args.jsonOut) {
    try {
      const jsonPath = resolve(process.cwd(), args.jsonOut);
      writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
      out(`\n${g('✅ JSON report written:')} ${b(jsonPath)}`);
    } catch (err) {
      out(`\n${y('⚠  Could not write JSON: ')}${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── Write YAML (skipped with --validate-only) ─────────────────────────────
  if (args.validateOnly) {
    out(`\n${d('ℹ  --validate-only: YAML not written.')}\n`);
    return;
  }

  try {
    if (!existsSync(outputDir)) mkdirSync(outputDir, { recursive: true });

    if (existsSync(outputPath)) {
      // Backups go into retailers/.backups/ (gitignored) so they never appear in
      // git status. Keep at most 3 per retailer — prune oldest when over limit.
      const backupsDir = join(outputDir, '.backups');
      if (!existsSync(backupsDir)) mkdirSync(backupsDir, { recursive: true });

      const stem = `${retailerId}.backup-`;
      const existing = readdirSync(backupsDir)
        .filter((f) => f.startsWith(stem) && f.endsWith('.yaml'))
        .sort(); // lexicographic = chronological (timestamp suffix)
      if (existing.length >= 3) {
        const toDelete = existing.slice(0, existing.length - 2);
        for (const old of toDelete) {
          try { unlinkSync(join(backupsDir, old)); } catch { /* ignore */ }
        }
      }
      const backup = join(backupsDir, `${retailerId}.backup-${Date.now()}.yaml`);
      copyFileSync(outputPath, backup);
      out(`\n${y(`⚠  Existing config backed up to: ${backup}`)}`);
    }

    writeFileSync(outputPath, yaml, 'utf8');
    out(`\n${g('✅ Config written:')} ${b(outputPath)}`);
    out(d(`   enabled: false — set to true only after manual verification\n`));
  } catch (err) {
    out(`\n${y('⚠  Could not write YAML: ')}${err instanceof Error ? err.message : String(err)}`);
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
