/**
 * Universal Retailer Site Inspector  v2
 * ───────────────────────────────────────
 * Inspects any website and produces a comprehensive report:
 *   • Framework detection (iPaper, Publitas, Flipsnack, Schwarz, …)
 *   • Full network traffic capture (XHR / Fetch)
 *   • DOM analysis (catalog links, download buttons, PDF links)
 *   • Auto-discovery of the catalog/prospekte section from a homepage
 *   • API endpoint discovery
 *   • Viewer page deep-dive + download interception
 *   • Screenshots (listing + viewer)
 *   • YAML config generation (with correct quoting)
 *
 * Usage:
 *   npx ts-node --transpile-only scripts/inspect-site.ts <URL> [--headless]
 *
 * Examples:
 *   npm run inspect -- https://filiale.kaufland.de/prospekte.html
 *   npm run inspect -- https://www.klingel.de
 *   npm run inspect -- https://www.lidl.de --headless
 */

import { chromium } from 'playwright';
import * as https from 'https';
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';

// ════════════════════════════════════════════════════════════════════════════
//  CLI
// ════════════════════════════════════════════════════════════════════════════
const args      = process.argv.slice(2);
const targetUrl = args.find((a) => a.startsWith('http'));
const headless  = args.includes('--headless');

if (!targetUrl) {
  console.error('\nUsage: npx ts-node --transpile-only scripts/inspect-site.ts <URL> [--headless]\n');
  process.exit(1);
}

// ════════════════════════════════════════════════════════════════════════════
//  Terminal colours
// ════════════════════════════════════════════════════════════════════════════
const C = {
  bold  : (s: string) => `\x1b[1m${s}\x1b[0m`,
  green : (s: string) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  red   : (s: string) => `\x1b[31m${s}\x1b[0m`,
  cyan  : (s: string) => `\x1b[36m${s}\x1b[0m`,
  dim   : (s: string) => `\x1b[2m${s}\x1b[0m`,
  bar   : (pct: number) => {
    const n = Math.max(0, Math.min(100, pct));
    const filled = Math.round(n / 5);
    return C.green('█'.repeat(filled)) + C.dim('░'.repeat(20 - filled)) + ` ${n}%`;
  },
};
const section = (t: string) => {
  const line = '─'.repeat(66);
  console.log(`\n${C.bold(line)}\n  ${C.bold(t)}\n${C.bold(line)}`);
};
const trunc = (s: string, n = 100) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const indent = (s: string, n = 5) => s.split('\n').map((l) => ' '.repeat(n) + l).join('\n');

// ════════════════════════════════════════════════════════════════════════════
//  Known flipbook / catalog viewer frameworks
// ════════════════════════════════════════════════════════════════════════════
const FRAMEWORKS = [
  { key: 'ipaper.io',        label: 'iPaper',          strategy: 'image-api',    confidence: 95 },
  { key: 'ipaper',           label: 'iPaper',          strategy: 'image-api',    confidence: 80 },
  { key: 'leaflets.schwarz', label: 'Schwarz Leaflets', strategy: 'pdf-browser', confidence: 90 },
  { key: 'publitas.com',     label: 'Publitas',        strategy: 'publitas-api', confidence: 95 },
  { key: 'publitas',         label: 'Publitas',        strategy: 'publitas-api', confidence: 80 },
  { key: 'flipsnack',        label: 'Flipsnack',       strategy: 'pdf-browser',  confidence: 80 },
  { key: 'yumpu.com',        label: 'Yumpu',           strategy: 'pdf-browser',  confidence: 85 },
  { key: 'issuu.com',        label: 'Issuu',           strategy: 'pdf-browser',  confidence: 85 },
  { key: 'paperturn',        label: 'Paperturn',       strategy: 'pdf-browser',  confidence: 80 },
  { key: 'anyflip',          label: 'AnyFlip',         strategy: 'pdf-browser',  confidence: 75 },
  { key: 'iflip',            label: 'iFlip',           strategy: 'pdf-browser',  confidence: 75 },
  { key: 'calameo',          label: 'Calameo',         strategy: 'pdf-browser',  confidence: 80 },
  { key: 'joomag',           label: 'Joomag',          strategy: 'pdf-browser',  confidence: 75 },
  { key: 'heyzine',          label: 'Heyzine',         strategy: 'pdf-browser',  confidence: 75 },
  { key: 'flippingbook',     label: 'FlippingBook',    strategy: 'pdf-browser',  confidence: 80 },
  { key: 'readz.com',        label: 'Readz',           strategy: 'pdf-browser',  confidence: 75 },
  { key: 'foleon',           label: 'Foleon',          strategy: 'pdf-browser',  confidence: 70 },
];

// Catalog/brochure nav keywords — scored by specificity
// HIGH score = almost certainly a catalog section
// LOW  score = might be a catalog section, but could also be e-commerce
const CATALOG_NAV_SCORED: Array<{ kw: string; score: number }> = [
  // Very specific — only appear on catalog/brochure pages
  { kw: 'prospekte',        score: 100 },
  { kw: 'prospekt',         score: 100 },
  { kw: 'wochenprospekt',   score: 100 },
  { kw: 'blaettkatalog',    score: 100 },
  { kw: 'blätt',            score:  95 },
  { kw: 'blaetter',         score:  95 },
  { kw: 'katalog',          score:  90 },
  { kw: 'catalogue',        score:  90 },
  { kw: 'catalog',          score:  90 },
  { kw: 'brochure',         score:  90 },
  { kw: 'leaflet',          score:  90 },
  { kw: 'weekly-ad',        score:  90 },
  { kw: 'weekly ad',        score:  90 },
  { kw: 'weekly circular',  score:  90 },
  { kw: 'circular',         score:  85 },
  { kw: 'flyer',            score:  85 },
  { kw: 'folder',           score:  80 },
  { kw: 'weekly',           score:  75 },
  // Lower confidence — generic terms that could match non-catalog pages
  { kw: 'angebote',         score:  40 },
  { kw: 'sonderangebot',    score:  35 },
  // Do NOT include: 'aktuell', 'aktuelle', 'angebot' — too generic, match product/trend pages
];
// Flat keyword list for backwards-compat
const CATALOG_NAV_KEYWORDS = CATALOG_NAV_SCORED.map((e) => e.kw);

// URL/title patterns that indicate a PRINT CATALOG ORDER page (not a digital viewer)
const PRINT_ORDER_PATTERNS = [
  /bestellen/i,         // "Katalog bestellen" (DE)
  /anforder/i,          // "Kataloganforderung" (DE)
  /request.*catalog/i,  // "Request catalog" (EN)
  /order.*catalog/i,    // "Order catalog" (EN)
  /free.*catalog/i,
  /gratis.*katalog/i,
  /catalog.*request/i,
  /subscribe/i,
  /print.*catalog/i,
  /print.*brochure/i,
];

// URL segments that indicate a NON-catalog page even if a nav keyword matched
const NON_CATALOG_PATH_PATTERNS = [
  /\/themenwelt\//i,
  /\/damen\//i, /\/herren\//i, /\/kinder\//i,
  /\/mode\//i,  /\/fashion\//i,
  /\/sale\//i,  /\/outlet\//i,
  /\/produkt\//i, /\/product\//i,
  /\/search/i,  /\/suche/i,
  /\/account/i, /\/login/i, /\/cart/i, /\/warenkorb/i,
  /\/blog\//i,  /\/news\//i, /\/presse\//i,
];

// STRICT catalog link patterns — for flyer card detection
// These are patterns that genuinely indicate a catalog viewer link, not just any page
const CATALOG_LINK_PATTERNS = [
  // External viewer domains
  /leaflets\.(kaufland|schwarz|lidl|aldi|rewe|penny|edeka)/i,
  /\.ipaper\.io\//i,
  /publitas\.com\//i,
  /flipsnack\.com\//i,
  /yumpu\.com\//i,
  /issuu\.com\//i,
  /paperturn\./i,
  /anyflip\.com\//i,
  /calameo\.com\//i,
  /joomag\.com\//i,
  /heyzine\.com\//i,
  /flippingbook\./i,
  // Internal catalog URL patterns — must be explicit
  /\/(prospekt|katalog|catalog|brochure|leaflet|flyer|blaetter|blaettkatalog|weekly-ad|circular)\//i,
  /\/(prospekte|kataloge|catalogs|brochures|leaflets|flyers)\//i,
  /[?&](prospekt|catalog|brochure|leaflet|flyer)=/i,
  /\/p\/(prospekt|catalog|blaett)/i,
];

// API patterns → strategy hints
const API_PATTERNS = [
  { pattern: /publitas\.com\/api/i,          label: 'Publitas API',    strategy: 'publitas-api' },
  { pattern: /publitas\.com\/[^/]+\/[^/]+\/publication/i, label: 'Publitas pub', strategy: 'publitas-api' },
  { pattern: /ipaper\.io.*\/api/i,           label: 'iPaper API',      strategy: 'image-api'    },
  { pattern: /endpoints\.leaflets\.schwarz/, label: 'Schwarz API',     strategy: 'pdf-browser'  },
  { pattern: /\/(flyer|leaflet|catalog|brochure).*\.json/i, label: 'JSON flyer data', strategy: 'pdf-api' },
  { pattern: /\/api\/v?\d*\/(flyer|leaflet|catalog|brochure|publication)/i, label: 'Flyer API', strategy: 'pdf-api' },
  { pattern: /\.pdf(\?|$)/i,                 label: 'Direct PDF',      strategy: 'pdf-api'     },
];

// Multi-language download keywords
const DOWNLOAD_KEYWORDS = [
  'download', 'pdf', 'herunterladen', 'speichern', 'télécharger', 'enregistrer',
  'descargar', 'guardar', 'scaricare', 'downloaderen', 'opslaan',
  'hämta', 'ladda ner', 'laste ned', 'hent', 'eksport', 'export',
];

// Cookie banner selectors (ordered: specific → generic)
const COOKIE_SELECTORS = [
  '#onetrust-accept-btn-handler',
  '#acceptAllCookies',
  '#accept-all-cookies',
  '[data-testid="cookie-accept-all"]',
  'button[id*="accept-all"]',
  'button[class*="accept-all"]',
  'button:has-text("Alle akzeptieren")',
  'button:has-text("Accept all")',
  'button:has-text("Accept All")',
  'button:has-text("Akzeptieren")',
  'button:has-text("Alle Cookies akzeptieren")',
  'button:has-text("Accepter tout")',
  'button:has-text("Aceptar todo")',
  'button:has-text("Accetta tutto")',
  'button:has-text("I agree")',
  '.cookie-accept',
  '.js-cookie-accept',
  '[aria-label="Accept cookies"]',
];

// ════════════════════════════════════════════════════════════════════════════
//  Types
// ════════════════════════════════════════════════════════════════════════════
interface CapturedResp   { url: string; status: number; contentType: string; body: string }
interface DetectedFW     { label: string; strategy: string; confidence: number; where: string }
interface DownloadButton { tag: string; id: string; cls: string; text: string; href: string; html: string }
interface FlyerLink      { href: string; text: string; selector: string; external: boolean }
interface ApiCall        { url: string; status: number; body: string }

// ════════════════════════════════════════════════════════════════════════════
//  Helpers
// ════════════════════════════════════════════════════════════════════════════
async function safeScroll(page: import('playwright').Page): Promise<void> {
  try {
    await page.evaluate(async () => {
      await new Promise<void>((resolve) => {
        let scrolled = 0;
        const timer = setInterval(() => {
          window.scrollBy(0, 600);
          scrolled += 600;
          if (scrolled >= document.body.scrollHeight) { clearInterval(timer); resolve(); }
        }, 150);
        setTimeout(() => { clearInterval(timer); resolve(); }, 10_000);
      });
    });
  } catch { /* page navigated mid-scroll */ }
}

function httpGet(url: string): Promise<{ status: number; body: string; ct: string }> {
  return new Promise((resolve) => {
    const lib = url.startsWith('https') ? https : http;
    const req = (lib as typeof https).request(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', Accept: 'application/json,*/*' },
      timeout: 8_000,
    }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: body.slice(0, 5_000), ct: res.headers['content-type'] ?? '' }));
    });
    req.on('error', () => resolve({ status: 0, body: '', ct: '' }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout', ct: '' }); });
    req.end();
  });
}

function slugify(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, '').replace(/\./g, '-'); }
  catch { return 'retailer'; }
}

/** Escape a value for use inside a YAML double-quoted string */
function yamlStr(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** True if the href matches any of our strict catalog link patterns */
function isCatalogLink(href: string): boolean {
  return CATALOG_LINK_PATTERNS.some((re) => re.test(href));
}

// ════════════════════════════════════════════════════════════════════════════
//  YAML generator
// ════════════════════════════════════════════════════════════════════════════
function generateYaml(data: {
  catalogUrl: string; retailerId: string; strategy: string;
  flyerLinks: FlyerLink[]; apiCalls: ApiCall[]; frameworks: DetectedFW[];
}): string {
  const today         = new Date().toISOString().slice(0, 10);
  const flyerSelector = data.flyerLinks.length > 0 ? data.flyerLinks[0].selector : 'a[href*="/prospekt"]';
  const apiEndpoint   = data.apiCalls.find(
    (c) => c.url.match(/\/(flyer|leaflet|catalog|brochure|publication)/i) && c.status === 200,
  )?.url ?? '';

  // For image-api (iPaper): resolve the magazine host from:
  //   1. External viewer links (e.g. folder.aldi.nl)
  //   2. API calls to known iPaper CMS domains (e.g. magazine.aldi-nord.de)
  const magazineHost = data.strategy === 'image-api'
    ? (() => {
        const ext = data.flyerLinks.find((l) => l.external);
        if (ext) { try { return new URL(ext.href).hostname; } catch { /* ignore */ } }
        // Fallback: find the magazine domain from network calls.
        // iPaper magazine URLs follow: https://{magazine-host}/{group}/{publication}/…
        // The magazine host is NOT ipaper.io / b-cdn.ipaper.io — it's a retailer-owned subdomain
        // (e.g. magazine.aldi-nord.de, folder.aldi.nl, catalogues.aldi-nord.fr).
        const ipaperCall = data.apiCalls.find((c) => {
          if (!/^https?:\/\//i.test(c.url)) return false;
          try {
            const h = new URL(c.url).hostname;
            // Exclude generic iPaper CDN/cloud domains — we want retailer-owned magazine hosts
            if (h.includes('ipaper.io') || h.includes('b-cdn.') || h.includes('cdn.')) return false;
            // Match URLs with iPaper CMS endpoints
            if (/\/(Image|GetPDF|GetBrochure)\.ashx/i.test(c.url)) return true;
            if (h.includes('ipapercms.dk')) return true;
            // Match retailer-owned magazine subdomains (magazine.*, folder.*, catalogues.*, etc.)
            if (/^(magazine|folder|catalogues?|catalog|magazine|brochure|prospekt)\./i.test(h)) return true;
          } catch { /* ignore */ }
          return false;
        });
        if (ipaperCall) { try { return new URL(ipaperCall.url).hostname; } catch { /* ignore */ } }
        return '';
      })()
    : '';

  // Strategy-specific extraction fields
  const strategyExtractionLines: string[] = [];
  if (data.strategy === 'image-api') {
    if (magazineHost) strategyExtractionLines.push(`  magazine_host: "${yamlStr(magazineHost)}"`);
    strategyExtractionLines.push(`  image_format: "jpeg"`);
  }
  if (data.strategy === 'pdf-api' && apiEndpoint) {
    strategyExtractionLines.push(`  api_endpoint: "${yamlStr(apiEndpoint)}"`);
  }
  if (data.strategy === 'publitas-api') {
    strategyExtractionLines.push(`  api_endpoint: "https://services.publitas.com"  # ← fill group path`);
  }
  if (data.strategy === 'pdf-browser') {
    strategyExtractionLines.push(`  wait_for_selector: ""   # ← CSS selector to wait for before scanning`);
  }

  const outputType = data.strategy === 'image-api' ? 'images' : 'pdf';

  const lines = [
    `retailer_id: "${yamlStr(data.retailerId)}"`,
    `display_name: "${yamlStr(data.retailerId.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()))}"`,
    `strategy: "${data.strategy}"`,
    `enabled: false`,
    `priority: 2`,
    `schedule: "0 6 * * 1"`,
    ``,
    `extraction:`,
    ...strategyExtractionLines,
    `  auth_type: "none"`,
    `  auth_config: {}`,
    `  output_type: "${outputType}"`,
    `  selectors:`,
    `    flyer_links: "${yamlStr(flyerSelector)}"`,
    `    title: "h1"`,
    `  selectors_version: "${today}"`,
    `  selector_baseline_score: 1.0`,
    `  scroll_trigger: false`,
    `  scroll_wait_ms: 2000`,
    `  scroll_cycles: 1`,
    `  scroll_steps: 5`,
    `  timeout_ms: 40000`,
    `  navigation_strategy: "domcontentloaded"`,
    `  rate_limit_ms: 300`,
    `  retry_attempts: 3`,
    `  retry_initial_delay_ms: 500`,
    `  max_file_size_mb: ${outputType === 'images' ? 10 : 200}`,
    `  user_agent: "rotating"`,
    `  proxy_required: false`,
    `  proxy_pool: "none"`,
    ``,
    `regions:`,
    `  de:`,
    `    catalog_url: "${yamlStr(data.catalogUrl)}"`,
  ];
  return lines.join('\n');
}

// ════════════════════════════════════════════════════════════════════════════
//  MAIN
// ════════════════════════════════════════════════════════════════════════════
(async () => {
  const startTime   = Date.now();
  const retailerId  = slugify(targetUrl);
  const outDir      = path.join(__dirname, '..');
  const createdFiles: string[] = [];  // track files written THIS run

  console.log(C.bold(`
╔═══════════════════════════════════════════════════════════════╗
║          Universal Retailer Site Inspector  v2               ║
╚═══════════════════════════════════════════════════════════════╝`));
  console.log(`  ${C.cyan('URL')}    : ${C.bold(targetUrl)}`);
  console.log(`  ${C.cyan('Mode')}   : ${headless ? 'headless' : 'headed'}`);
  console.log(`  ${C.cyan('Output')} : ${outDir}\n`);

  const browser = await chromium.launch({ headless });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    acceptDownloads: true,
    locale: 'de-DE',
  });

  // ── Network capture ───────────────────────────────────────────────────────
  const captured: CapturedResp[] = [];
  const allUrls: string[]        = [];

  context.on('request', (req) => allUrls.push(req.url()));
  context.on('response', async (resp) => {
    const url = resp.url();
    if (url.match(/(google-analytics|googletagmanager|doubleclick|facebook|pinterest|twitter|fonts\.g|\.woff|\.png|\.jpg|\.svg|\.gif|\.ico)/i)) return;
    const ct = resp.headers()['content-type'] ?? '';
    if (!ct.includes('json') && !ct.includes('html') && !ct.includes('text')) return;
    try { captured.push({ url, status: resp.status(), contentType: ct, body: (await resp.text()).slice(0, 8_000) }); }
    catch { /* gone */ }
  });

  const page = await context.newPage();
  const TIMEOUT = 40_000;

  // ══════════════════════════════════════════════════════════════════════════
  //  ① LISTING PAGE
  // ══════════════════════════════════════════════════════════════════════════
  section('① Loading Page');
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: TIMEOUT });
  await page.waitForTimeout(2_000);

  // Cookie banner
  let cookieDismissed = false;
  for (const sel of COOKIE_SELECTORS) {
    const btn = page.locator(sel).first();
    if (await btn.isVisible({ timeout: 1_200 }).catch(() => false)) {
      await btn.click().catch(() => null);
      cookieDismissed = true;
      console.log(C.green(`  ✅ Cookie banner dismissed (${sel})`));
      await page.waitForTimeout(1_000);
      break;
    }
  }
  if (!cookieDismissed) console.log(C.dim('  (no cookie banner)'));

  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => null);
  console.log(C.green(`  ✅ Settled: ${page.url()}`));
  console.log(C.dim(`     Title : ${await page.title()}`));

  await safeScroll(page);
  await page.waitForTimeout(1_500);
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => null);

  const listingShot = path.join(outDir, `${retailerId}-listing.png`);
  await page.screenshot({ path: listingShot, fullPage: false }).catch(() => null);
  createdFiles.push(listingShot);
  console.log(C.green(`  📸 ${path.basename(listingShot)}`));

  // ══════════════════════════════════════════════════════════════════════════
  //  ② FRAMEWORK DETECTION
  // ══════════════════════════════════════════════════════════════════════════
  section('② Framework Detection');
  const detectedFWs: DetectedFW[] = [];
  const pageHtml: string = await page.evaluate(() => document.documentElement.innerHTML).catch(() => '');

  for (const fw of FRAMEWORKS) {
    const inHtml    = pageHtml.toLowerCase().includes(fw.key.toLowerCase());
    const inNetwork = allUrls.some((u) => u.toLowerCase().includes(fw.key.toLowerCase()));
    if (inHtml || inNetwork) {
      const where = inHtml ? 'page HTML' : `network: ${trunc(allUrls.find((u) => u.toLowerCase().includes(fw.key.toLowerCase())) ?? '', 60)}`;
      if (!detectedFWs.find((f) => f.label === fw.label)) {
        detectedFWs.push({ ...fw, where });
      }
    }
  }

  if (detectedFWs.length > 0) {
    for (const fw of detectedFWs) {
      console.log(`  ${C.green('✅')} ${C.bold(fw.label.padEnd(20))} strategy: ${C.cyan(fw.strategy)}  ${C.bar(fw.confidence)}`);
      console.log(`     ${C.dim('Source: ' + fw.where)}`);
    }
  } else {
    console.log(C.yellow('  ⚠  No known flipbook framework detected — will analyse network + DOM'));
  }

  // ══════════════════════════════════════════════════════════════════════════
  //  ③ NETWORK ANALYSIS
  // ══════════════════════════════════════════════════════════════════════════
  section('③ Network Analysis');
  const relevantApis: ApiCall[] = captured
    .filter((r) => r.contentType.includes('json'))
    .filter((r) => !r.url.match(/(onetrust|cookielaw|usercentrics|adobedtm|demdex|analytics|cloudflare)/i))
    .map((r) => ({ url: r.url, status: r.status, body: r.body.slice(0, 600) }));

  const apiStrategyHints: string[] = [];

  if (relevantApis.length > 0) {
    for (const api of relevantApis) {
      const sc = api.status < 300 ? C.green : api.status < 400 ? C.yellow : C.red;
      console.log(`  [${sc(String(api.status))}] ${trunc(api.url, 88)}`);
      try {
        const data = JSON.parse(api.body);
        const items: unknown[] = Array.isArray(data) ? data
          : (Object.values(data) as unknown[]).find((v) => Array.isArray(v) && (v as unknown[]).length > 0) as unknown[] ?? [];
        if (items.length > 0) {
          const first = items[0] as Record<string, unknown>;
          console.log(C.dim(`       Array[${items.length}] keys: ${Object.keys(first).join(', ')}`));
          const pdfKey = Object.keys(first).find((k) => typeof first[k] === 'string' && (first[k] as string).includes('.pdf'));
          const urlKey = Object.keys(first).find((k) => k.match(/^(url|link|href|src)$/i));
          if (pdfKey) console.log(C.green(`       PDF field  : "${pdfKey}" = ${first[pdfKey]}`));
          if (urlKey) console.log(C.cyan( `       URL field  : "${urlKey}" = ${first[urlKey]}`));
        }
      } catch { /* not JSON */ }
      for (const pat of API_PATTERNS) {
        if (pat.pattern.test(api.url) && !apiStrategyHints.includes(pat.label)) {
          apiStrategyHints.push(pat.label);
        }
      }
    }
  } else {
    console.log(C.dim('  (no meaningful JSON API calls on listing page)'));
  }

  if (apiStrategyHints.length > 0) {
    console.log(C.cyan('\n  API hints:'));
    apiStrategyHints.forEach((h) => console.log(`    ${C.green('→')} ${h}`));
  }

  // ══════════════════════════════════════════════════════════════════════════
  //  ④ CATALOG LINK DETECTION  (strict — external viewers OR explicit URL patterns)
  // ══════════════════════════════════════════════════════════════════════════
  section('④ Catalog / Flyer Links');

  let flyerLinks: FlyerLink[] = await page.evaluate(
    ([patterns, navKws]: [string[], string[]]) => {
      const results: { href: string; text: string; selector: string; external: boolean }[] = [];
      const seen = new Set<string>();
      const originHost = location.hostname;

      document.querySelectorAll('a[href]').forEach((el) => {
        const a = el as HTMLAnchorElement;
        const href = a.href;
        if (!href || !href.startsWith('http') || seen.has(href.split('?')[0])) return;

        const host    = (() => { try { return new URL(href).hostname; } catch { return ''; } })();
        const isExternal = host !== originHost;
        const text    = (a.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
        const allCls  = ((a.className ?? '') + ' ' + ((a.closest('[class]') as HTMLElement | null)?.className ?? '')).toLowerCase();

        // Check against strict catalog patterns
        const matchesPattern = patterns.some((p) => new RegExp(p, 'i').test(href));

        // External viewer links are almost always catalogs
        if (isExternal && matchesPattern) {
          seen.add(href.split('?')[0]);
          results.push({ href, text, selector: allCls.match(/[\w-]*(flyer|tile|card|catalog|leaflet|teaser|item)[\w-]*/)?.[0] ? `.${allCls.match(/[\w-]*(flyer|tile|card|catalog|leaflet|teaser|item)[\w-]*/)?.[0]} a` : `a[href*="${new URL(href).hostname}"]`, external: true });
          return;
        }

        // Internal catalog page link — strict URL match only
        if (!isExternal && matchesPattern) {
          seen.add(href.split('?')[0]);
          const navKw = navKws.find((kw) => href.toLowerCase().includes(kw));
          results.push({ href, text, selector: navKw ? `a[href*="${navKw}"]` : 'a', external: false });
        }
      });
      return results.slice(0, 12);
    },
    [
      CATALOG_LINK_PATTERNS.map((r) => r.source),
      CATALOG_NAV_KEYWORDS,
    ] as [string[], string[]],
  ).catch(() => [] as FlyerLink[]);

  if (flyerLinks.length > 0) {
    console.log(C.green(`  Found ${flyerLinks.length} catalog link(s):`));
    for (const lnk of flyerLinks) {
      const badge = lnk.external ? C.cyan('[external viewer]') : C.dim('[internal page]');
      console.log(`  ${C.green('●')} ${badge} ${trunc(lnk.href, 80)}`);
      console.log(`     text: "${lnk.text}"   selector: ${lnk.selector}`);
    }
  } else {
    console.log(C.yellow('  ⚠  No strict catalog links found on this page'));

    // ── Auto-discovery: look for nav links to catalog section ────────────────
    console.log(C.cyan('\n  🔍 Auto-discovering catalog/prospekte section from navigation…'));

    // Score each candidate nav link by keyword specificity + penalise non-catalog paths
    const navLinks: { href: string; text: string; score: number }[] = await page.evaluate(
      ([scored, excludePatterns]: [Array<{ kw: string; score: number }>, string[]]) => {
        const results: { href: string; text: string; score: number }[] = [];
        const seen = new Set<string>();

        document.querySelectorAll('a[href]').forEach((el) => {
          const a    = el as HTMLAnchorElement;
          const href = a.href;
          if (!href || !href.startsWith('http') || seen.has(href)) return;
          const text = (a.textContent ?? '').trim().replace(/\s+/g, ' ');
          const combined = (text + ' ' + href).toLowerCase();

          // Sum scores of all matching keywords
          let score = 0;
          for (const { kw, score: s } of scored) {
            if (combined.includes(kw.toLowerCase())) score = Math.max(score, s);
          }
          if (score === 0) return;

          // Penalise known non-catalog URL patterns
          for (const pat of excludePatterns) {
            if (new RegExp(pat, 'i').test(href)) { score -= 60; break; }
          }
          if (score <= 0) return;

          seen.add(href);
          results.push({ href, text: text.slice(0, 80), score });
        });

        return results.sort((a, b) => b.score - a.score)
          .filter((r, i, arr) => arr.findIndex((x) => x.href === r.href) === i)
          .slice(0, 8);
      },
      [
        CATALOG_NAV_SCORED,
        NON_CATALOG_PATH_PATTERNS.map((r) => r.source),
      ] as [Array<{ kw: string; score: number }>, string[]],
    ).catch(() => [] as { href: string; text: string; score: number }[]);

    if (navLinks.length > 0) {
      console.log(C.green(`  Found ${navLinks.length} candidate navigation link(s):`));
      navLinks.forEach((l) => {
        const conf = l.score >= 80 ? C.green : l.score >= 40 ? C.yellow : C.red;
        console.log(`    ${conf('→')} [score:${String(l.score).padStart(3)}] "${l.text}"  ${trunc(l.href, 65)}`);
      });

      // Only follow the best link if score is high enough (≥ 40 after penalties)
      const candidate = navLinks[0];
      if (candidate.score < 40) {
        console.log(C.yellow(`\n  ⚠  Best candidate score (${candidate.score}) is too low — skipping auto-navigation`));
        console.log(C.dim('     This site likely does not use traditional PDF catalogs/flyers'));
        console.log(C.dim('     Try: pass the specific catalog page URL directly if one exists'));
      } else {
        // High-confidence candidate — navigate to it
        console.log(C.bold(`\n  Navigating to: ${candidate.href}`));
        await page.goto(candidate.href, { waitUntil: 'domcontentloaded', timeout: TIMEOUT });
        await page.waitForTimeout(2_000);
        await page.waitForLoadState('networkidle', { timeout: 12_000 }).catch(() => null);
        await safeScroll(page);
        await page.waitForTimeout(1_500);

        const discoveredUrl   = page.url();
        const discoveredTitle = await page.title();
        console.log(C.green(`  ✅ Now at: ${discoveredUrl}`));
        console.log(C.dim(`     Title: ${discoveredTitle}`));

        // Detect print-catalog-order pages immediately — no point scanning for viewer links
        const isPrintOrderPage = PRINT_ORDER_PATTERNS.some(
          (re) => re.test(discoveredTitle) || re.test(discoveredUrl),
        );
        if (isPrintOrderPage) {
          console.log(C.yellow('\n  ⚠  This is a PRINT CATALOG ORDER page, not a digital viewer'));
          console.log(C.dim(`     "${discoveredTitle}"`));
          console.log(C.dim('     → klingel.de distributes physical print catalogs only'));
          console.log(C.dim('     → No PDF download / flipbook viewer exists for this site'));
          console.log(C.dim('     → This retailer cannot be crawled with the current strategies'));
          const newShot = path.join(outDir, `${retailerId}-catalog-page.png`);
          await page.screenshot({ path: newShot, fullPage: false }).catch(() => null);
          createdFiles.push(newShot);
          console.log(C.green(`  📸 ${path.basename(newShot)}`));
          // Skip the rest of the catalog link detection
        } else {

        const newShot = path.join(outDir, `${retailerId}-catalog-page.png`);
        await page.screenshot({ path: newShot, fullPage: false }).catch(() => null);
        createdFiles.push(newShot);
        console.log(C.green(`  📸 ${path.basename(newShot)}`));

        // Re-run catalog link detection on the discovered page
        flyerLinks = await page.evaluate(
          ([patterns, navKws]: [string[], string[]]) => {
            const results: { href: string; text: string; selector: string; external: boolean }[] = [];
            const seen = new Set<string>();
            const originHost = location.hostname;
            document.querySelectorAll('a[href]').forEach((el) => {
              const a = el as HTMLAnchorElement;
              const href = a.href;
              if (!href || !href.startsWith('http') || seen.has(href.split('?')[0])) return;
              const host = (() => { try { return new URL(href).hostname; } catch { return ''; } })();
              const isExternal = host !== originHost;
              const text = (a.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
              const allCls = ((a.className ?? '') + ' ' + ((a.closest('[class]') as HTMLElement | null)?.className ?? '')).toLowerCase();
              const matchesPattern = patterns.some((p) => new RegExp(p, 'i').test(href));
              if (matchesPattern) {
                seen.add(href.split('?')[0]);
                const navKw = navKws.find((kw) => href.toLowerCase().includes(kw));
                const clsMatch = allCls.match(/[\w-]*(flyer|tile|card|catalog|leaflet|teaser|item)[\w-]*/)?.[0];
                results.push({ href, text, selector: clsMatch ? `.${clsMatch} a` : (navKw ? `a[href*="${navKw}"]` : 'a'), external: isExternal });
              }
            });
            return results.slice(0, 12);
          },
          [CATALOG_LINK_PATTERNS.map((r) => r.source), CATALOG_NAV_KEYWORDS] as [string[], string[]],
        ).catch(() => [] as FlyerLink[]);

        if (flyerLinks.length > 0) {
          console.log(C.green(`\n  Found ${flyerLinks.length} catalog link(s) on discovered page:`));
          for (const lnk of flyerLinks) {
            const badge = lnk.external ? C.cyan('[external viewer]') : C.dim('[internal page]');
            console.log(`  ${C.green('●')} ${badge} ${trunc(lnk.href, 80)}`);
            console.log(`     text: "${lnk.text}"   selector: ${lnk.selector}`);
          }
        } else {
          console.log(C.yellow('  ⚠  Still no catalog links — site may use non-standard patterns'));
          console.log(C.dim('     Check the screenshots and inspect the page manually'));
        }
        } // end non-print-order branch
      }
    } else {
      console.log(C.yellow('  No catalog navigation links found'));
      console.log(C.dim('  → This site likely does not publish PDF flyers/catalogs'));
      console.log(C.dim('  → If a catalog page exists, pass its URL directly instead of the homepage'));
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  //  ⑤ DOWNLOAD BUTTON DETECTION
  // ══════════════════════════════════════════════════════════════════════════
  section('⑤ Download Buttons & PDF Links');
  const dlRe = DOWNLOAD_KEYWORDS.join('|');

  const rawBtns: DownloadButton[] = await page.evaluate((reStr: string) => {
    const re = new RegExp(reStr, 'i');
    const results: { tag: string; id: string; cls: string; text: string; href: string; html: string }[] = [];
    document.querySelectorAll('a, button, [role="button"], input[type="button"]').forEach((el) => {
      const text = ((el.textContent ?? '') + ' ' + (el.getAttribute('aria-label') ?? '') + ' ' + (el.getAttribute('title') ?? '')).trim();
      const href  = (el as HTMLAnchorElement).href ?? '';
      if (re.test(text) || href.match(/\.pdf($|\?)/i) || (el as HTMLAnchorElement).download) {
        results.push({ tag: el.tagName, id: el.id ?? '', cls: el.className?.toString().slice(0, 80) ?? '',
                       text: text.slice(0, 100), href, html: el.outerHTML.slice(0, 250) });
      }
    });
    return results.slice(0, 12);
  }, dlRe).catch(() => [] as DownloadButton[]);

  // Filter cookie/consent false positives
  const downloadBtns = rawBtns.filter(
    (b) => !b.html.match(/(onetrust|usercentrics|cookie|consent|ot-link|uc-btn)/i),
  );

  if (downloadBtns.length > 0) {
    console.log(C.green(`  Found ${downloadBtns.length} download button(s):`));
    for (const btn of downloadBtns) {
      console.log(`  ${C.green('●')} <${btn.tag}> id="${btn.id}"`);
      console.log(`     text : "${btn.text}"`);
      console.log(`     href : ${btn.href || C.dim('(dynamic)')}`);
      console.log(`     HTML : ${C.dim(trunc(btn.html, 180))}`);
    }
  } else {
    console.log(C.dim('  (none on current page — likely on the viewer page)'));
  }

  const pdfLinks: string[] = await page.evaluate(() =>
    Array.from(document.querySelectorAll('a[href*=".pdf"], a[download]'))
      .map((a) => (a as HTMLAnchorElement).href)
      .filter((h, i, arr) => arr.indexOf(h) === i).slice(0, 8),
  ).catch(() => [] as string[]);

  if (pdfLinks.length > 0) {
    console.log(C.green(`\n  Direct PDF links: ${pdfLinks.length}`));
    pdfLinks.forEach((l) => console.log(`    ${C.green('●')} ${trunc(l)}`));
  }

  // ══════════════════════════════════════════════════════════════════════════
  //  ⑥ VIEWER PAGE
  // ══════════════════════════════════════════════════════════════════════════
  const viewerLink = flyerLinks.find((l) => l.external) ?? flyerLinks[0];
  const viewerUrl  = viewerLink?.href.split('?')[0] ?? '';

  if (viewerUrl && viewerUrl !== page.url()) {
    section(`⑥ Viewer Page — ${trunc(viewerUrl, 56)}`);

    await page.goto(viewerUrl, { waitUntil: 'domcontentloaded', timeout: TIMEOUT });
    await page.waitForTimeout(6_000);
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => null);
    await page.waitForTimeout(2_000);

    const finalUrl    = page.url();
    const viewerTitle = await page.title();
    console.log(`  Final URL  : ${C.bold(finalUrl)}`);
    console.log(`  Title      : ${viewerTitle}`);

    // Framework re-check
    const vHtml: string = await page.evaluate(() => document.documentElement.innerHTML).catch(() => '');
    for (const fw of FRAMEWORKS) {
      if ((vHtml.toLowerCase().includes(fw.key.toLowerCase()) || allUrls.some((u) => u.toLowerCase().includes(fw.key.toLowerCase()))) &&
          !detectedFWs.find((f) => f.label === fw.label)) {
        detectedFWs.push({ ...fw, where: 'viewer page' });
        console.log(C.cyan(`\n  ✅ Framework detected on viewer: ${C.bold(fw.label)} — strategy: ${fw.strategy}  ${C.bar(fw.confidence)}`));
      }
    }

    // Scripts
    const scripts: string[] = await page.evaluate(() =>
      Array.from(document.querySelectorAll('script[src]'))
        .map((s) => (s as HTMLScriptElement).src)
        .filter((s) => !s.match(/(google|analytics|adobe|pinterest|cookielaw|usercentrics)/i)),
    ).catch(() => [] as string[]);
    if (scripts.length > 0) {
      console.log(C.cyan('\n  External scripts:'));
      scripts.forEach((s) => console.log(`    ${C.dim(trunc(s, 90))}`));
    }

    // New API calls from viewer
    const beforeLen = relevantApis.length;
    const viewerApis = captured
      .filter((r) => r.contentType.includes('json'))
      .filter((r) => !r.url.match(/(onetrust|cookielaw|usercentrics|analytics|adobe|pinterest)/i))
      .filter((r) => !relevantApis.find((a) => a.url === r.url))
      .map((r) => ({ url: r.url, status: r.status, body: r.body.slice(0, 600) }));

    relevantApis.push(...viewerApis);
    if (viewerApis.length > 0) {
      console.log(C.cyan(`\n  New API calls on viewer (${viewerApis.length}):`));
      for (const api of viewerApis) {
        const sc = api.status < 300 ? C.green : C.yellow;
        console.log(`    [${sc(String(api.status))}] ${trunc(api.url)}`);
        if (api.body && api.body.length < 400) console.log(`           ${C.dim(trunc(api.body, 300))}`);
      }
    }

    // Download buttons on viewer
    const vBtnsRaw: DownloadButton[] = await page.evaluate((reStr: string) => {
      const re = new RegExp(reStr, 'i');
      const results: { tag: string; id: string; cls: string; text: string; href: string; html: string }[] = [];
      document.querySelectorAll('a, button, [role="button"]').forEach((el) => {
        const text = ((el.textContent ?? '') + ' ' + (el.getAttribute('aria-label') ?? '') + ' ' + (el.getAttribute('title') ?? '')).trim();
        const href  = (el as HTMLAnchorElement).href ?? '';
        if (re.test(text) || href.match(/\.pdf($|\?)/i) || (el as HTMLAnchorElement).download) {
          results.push({ tag: el.tagName, id: el.id ?? '', cls: el.className?.toString().slice(0, 80) ?? '',
                         text: text.slice(0, 100), href, html: el.outerHTML.slice(0, 250) });
        }
      });
      return results.slice(0, 8);
    }, dlRe).catch(() => [] as DownloadButton[]);

    const vBtns = vBtnsRaw.filter((b) => !b.html.match(/(onetrust|usercentrics|cookie|consent|ot-link)/i));
    if (vBtns.length > 0) {
      console.log(C.green(`\n  Download buttons on viewer: ${vBtns.length}`));
      for (const btn of vBtns) {
        console.log(`  ${C.green('●')} <${btn.tag}> id="${btn.id}"`);
        console.log(`     text : "${btn.text}"`);
        console.log(`     href : ${btn.href || C.dim('(dynamic)')}`);
        console.log(`     HTML : ${C.dim(trunc(btn.html, 180))}`);
      }
    } else {
      console.log(C.yellow('  ⚠  No download buttons visible (may be behind a menu / not yet rendered)'));
      // Scan all frames
      for (const frame of page.frames()) {
        const fUrl = frame.url();
        if (!fUrl || fUrl === 'about:blank') continue;
        console.log(`  ${C.dim('Frame:')} ${fUrl}`);
        try {
          const fb = await frame.evaluate((reStr: string) => {
            const re = new RegExp(reStr, 'i');
            return Array.from(document.querySelectorAll('a, button, [role="button"]'))
              .filter((el) => re.test((el.textContent ?? '') + (el.getAttribute('aria-label') ?? '')))
              .map((el) => `${el.tagName} id="${el.id}" text="${(el.textContent ?? '').trim().slice(0, 60)}"`)
              .slice(0, 4);
          }, dlRe);
          fb.forEach((s) => console.log(`    ${C.green('●')} ${s}`));
        } catch { console.log(`    ${C.dim('(cross-origin)')}`); }
      }
    }

    // Screenshot
    const vShot = path.join(outDir, `${retailerId}-viewer.png`);
    await page.screenshot({ path: vShot, fullPage: false }).catch(() => null);
    createdFiles.push(vShot);
    console.log(C.green(`\n  📸 ${path.basename(vShot)}`));

    // ── ⑦ Download intercept ────────────────────────────────────────────────
    section('⑦ Download Intercept');
    const dlSelectors = [
      '#modDownloadPdfBtn', '#modDownloadPdfListBtn', '#downloadBtn', '#download-btn',
      '[data-testid*="download"]', '[aria-label*="ownload"]', '[aria-label*="PDF"]',
      '[title*="ownload"]', '[title*="PDF"]', 'a[download]', 'a[href*=".pdf"]',
      ...vBtns.map((b) => b.id ? `#${b.id}` : b.cls ? `.${b.cls.trim().split(' ')[0]}` : b.tag.toLowerCase()),
    ];

    let intercepted = false;
    for (const sel of dlSelectors) {
      const el = page.locator(sel).first();
      if (!await el.isVisible({ timeout: 800 }).catch(() => false)) continue;
      console.log(C.cyan(`  Clicking: ${sel}`));
      try {
        const dlPromise = page.waitForEvent('download', { timeout: 8_000 });
        await el.click();
        const dl = await dlPromise;
        console.log(C.green(`\n  ✅ Download intercepted!`));
        console.log(`     URL      : ${C.bold(dl.url())}`);
        console.log(`     Filename : ${dl.suggestedFilename()}`);
        await dl.cancel();
        intercepted = true;
        break;
      } catch {
        if (page.url().match(/\.pdf($|\?)/i)) {
          console.log(C.green(`  ✅ Navigated to PDF: ${page.url()}`));
          intercepted = true; break;
        }
      }
    }
    if (!intercepted) {
      console.log(C.yellow('  ⚠  Could not auto-intercept download — check viewer screenshot'));
      const pdfNet = Array.from(new Set(allUrls)).filter((u) => u.match(/\.pdf($|\?|#)/i));
      if (pdfNet.length > 0) {
        console.log(C.cyan('  PDF URLs seen in network:'));
        pdfNet.forEach((u) => console.log(`    ${C.green('●')} ${u}`));
      }
    }
  } else if (viewerUrl) {
    console.log(C.dim('\n  (viewer URL same as current page — skipping viewer step)'));
  }

  // ══════════════════════════════════════════════════════════════════════════
  //  ⑧ STRATEGY SCORING
  // ══════════════════════════════════════════════════════════════════════════
  section('⑧ Strategy Recommendation');
  const scores: Record<string, number> = { 'image-api': 0, 'publitas-api': 0, 'pdf-api': 0, 'pdf-browser': 0 };

  for (const fw of detectedFWs)          scores[fw.strategy]    = (scores[fw.strategy]    ?? 0) + fw.confidence;
  for (const h of apiStrategyHints) {
    if (h.includes('Publitas'))            scores['publitas-api'] += 40;
    else if (h.includes('iPaper'))         scores['image-api']    += 40;
    else if (h.includes('Direct PDF'))     scores['pdf-api']      += 50;
    else if (h.includes('JSON flyer'))     scores['pdf-api']      += 25;
    else if (h.includes('Flyer API'))      scores['pdf-api']      += 35;
  }
  if (pdfLinks.length > 0)                scores['pdf-api']      += 50;
  if (flyerLinks.some((l) => l.external)) scores['pdf-browser']  += 15;  // small base for any viewer

  const sorted      = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const recommended = sorted[0][0];
  const topScore    = sorted[0][1];
  const confidence  = Math.min(topScore, 100);

  for (const [strategy, score] of sorted) {
    const marker = strategy === recommended ? C.green('▶ RECOMMENDED') : C.dim('             ');
    console.log(`  ${marker}  ${C.bold(strategy.padEnd(16))} ${C.bar(Math.min(score, 100))}`);
  }

  if (confidence < 30) {
    console.log(C.yellow(`\n  ⚠  Low confidence (${confidence}%) — manual inspection recommended`));
    console.log(C.dim('     Check the screenshots and pass the specific catalog/prospekte page URL'));
  }

  // ══════════════════════════════════════════════════════════════════════════
  //  ⑨ YAML
  // ══════════════════════════════════════════════════════════════════════════
  section('⑨ Generated YAML Config');
  const catalogUrl = page.url() !== targetUrl ? page.url() : targetUrl;
  const yaml = generateYaml({ catalogUrl, retailerId, strategy: recommended, flyerLinks, apiCalls: relevantApis, frameworks: detectedFWs });

  const retailersDir = path.join(outDir, 'retailers');
  if (fs.existsSync(retailersDir)) {
    const yamlPath2 = path.join(retailersDir, `${retailerId}.yaml`);
    fs.writeFileSync(yamlPath2, yaml);
    createdFiles.push(yamlPath2);
    console.log(C.green(`  ✅ Saved: retailers/${retailerId}.yaml`));
    console.log(C.yellow('     enabled: false — review before enabling'));
  }
  console.log(C.dim('\n  ─── YAML ──────────────────────────────────────────────\n'));
  console.log(indent(yaml));

  // ══════════════════════════════════════════════════════════════════════════
  //  ⑩ SUMMARY
  // ══════════════════════════════════════════════════════════════════════════
  section('⑩ Summary');
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  const report  = {
    url: targetUrl, retailerId, catalogUrl, timestamp: new Date().toISOString(), elapsedSeconds: elapsed,
    recommendation: { strategy: recommended, confidence },
    detectedFrameworks: detectedFWs, flyerLinks, downloadButtons: downloadBtns,
    pdfLinks, apiCalls: relevantApis.map((r) => ({ url: r.url, status: r.status })),
    allNetworkUrls: Array.from(new Set(allUrls)).filter((u) => !u.match(/(google-analytics|doubleclick|facebook|pinterest|onetrust|usercentrics)/i)).slice(0, 120),
    generatedYaml: yaml,
  };

  const reportPath = path.join(outDir, `${retailerId}-report.json`);
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  createdFiles.push(reportPath);

  console.log(`  ${C.cyan('Retailer ID')}   : ${C.bold(retailerId)}`);
  console.log(`  ${C.cyan('Strategy')}      : ${C.bold(recommended)}  (confidence: ${confidence}%)`);
  console.log(`  ${C.cyan('Frameworks')}    : ${detectedFWs.map((f) => f.label).join(', ') || C.dim('none detected')}`);
  console.log(`  ${C.cyan('Catalog links')} : ${flyerLinks.length}`);
  console.log(`  ${C.cyan('Download btns')} : ${downloadBtns.length}`);
  console.log(`  ${C.cyan('PDF links')}     : ${pdfLinks.length}`);
  console.log(`  ${C.cyan('API calls')}     : ${relevantApis.length}`);
  console.log(`  ${C.cyan('Time')}          : ${elapsed}s`);
  console.log('');
  // Only list files actually created in this run
  for (const f of createdFiles) {
    const base = path.basename(f);
    const icon = f.endsWith('.json') ? '📄' : f.endsWith('.yaml') ? '📝' : '📸';
    console.log(`  ${C.green(icon)} ${base}`);
  }
  const yamlPath = path.join(outDir, `retailers/${retailerId}.yaml`);
  if (fs.existsSync(yamlPath) && !createdFiles.includes(yamlPath)) {
    console.log(`  ${C.green('📝')} retailers/${retailerId}.yaml`);
  }
  console.log('');

  await browser.close();
})();
