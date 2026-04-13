/**
 * Kaufland Prospekte — Live Inspection Script (v4)
 *
 * Run:  npx ts-node scripts/inspect-kaufland.ts
 *
 * Phase 1 — Probe endpoints.leaflets.schwarz/v4/ directly with the leaflet ID
 * Phase 2 — Viewer page: wait for full render, find toolbar download button
 * Phase 3 — Intercept the PDF download URL
 */

import { chromium } from 'playwright';
import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';

const CATALOG_URL = 'https://filiale.kaufland.de/prospekte.html';
const HEADLESS     = false;
const TIMEOUT      = 40_000;

const b = (s: string) => `\x1b[1m${s}\x1b[0m`;
const g = (s: string) => `\x1b[32m${s}\x1b[0m`;
const y = (s: string) => `\x1b[33m${s}\x1b[0m`;
const d = (s: string) => `\x1b[2m${s}\x1b[0m`;
const section = (t: string) =>
  console.log(`\n${b('─'.repeat(64))}\n  ${b(t)}\n${b('─'.repeat(64))}`);
const trunc = (s: string, n = 110) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// ── Simple HTTPS GET helper ───────────────────────────────────────────────────
function httpGet(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const options = {
      hostname: parsed.hostname,
      path: parsed.pathname + parsed.search,
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'application/json, */*',
        ...headers,
      },
    };
    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

// ── Safe scroll ───────────────────────────────────────────────────────────────
async function safeScroll(page: import('playwright').Page): Promise<void> {
  try {
    await page.evaluate(async () => {
      await new Promise<void>((resolve) => {
        let scrolled = 0;
        const timer = setInterval(() => {
          window.scrollBy(0, 400);
          scrolled += 400;
          if (scrolled >= document.body.scrollHeight) { clearInterval(timer); resolve(); }
        }, 100);
        setTimeout(() => { clearInterval(timer); resolve(); }, 8_000);
      });
    });
  } catch { /* navigation mid-scroll — fine */ }
}

(async () => {
  const browser = await chromium.launch({ headless: HEADLESS });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    acceptDownloads: true,
  });

  // Capture API responses eagerly
  type CapturedResp = { url: string; status: number; body: string };
  const apiResponses: CapturedResp[] = [];
  context.on('response', async (resp) => {
    const url = resp.url();
    if (!url.includes('kaufland') && !url.includes('leaflets') && !url.includes('schwarz')) return;
    const ct = resp.headers()['content-type'] ?? '';
    if (!ct.includes('json') && !ct.includes('text')) return;
    try { apiResponses.push({ url, status: resp.status(), body: (await resp.text()).slice(0, 10_000) }); }
    catch { /* gone */ }
  });

  // Track ALL request URLs
  const allUrls: string[] = [];
  context.on('request', (req) => allUrls.push(req.url()));

  const page = await context.newPage();

  // ══════════════════════════════════════════════════════════════════════════
  //  LISTING PAGE — get flyer tile links
  // ══════════════════════════════════════════════════════════════════════════
  console.log(b('\n🔍  Loading listing page…'));
  await page.goto(CATALOG_URL, { waitUntil: 'domcontentloaded', timeout: TIMEOUT });
  await page.waitForTimeout(2_000);

  // Accept cookie banner
  for (const sel of ['#onetrust-accept-btn-handler', 'button:has-text("Alle akzeptieren")']) {
    const btn = page.locator(sel).first();
    if (await btn.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await btn.click(); await page.waitForTimeout(1_000); break;
    }
  }
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => null);
  await safeScroll(page);
  await page.waitForTimeout(1_500);
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => null);

  // Collect flyer links
  let flyerLinks: string[] = [];
  try {
    flyerLinks = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a'))
        .map((a) => a.href)
        .filter((h) => h.includes('leaflets.kaufland.com'))
        .filter((h, i, arr) => arr.indexOf(h) === i)
        .slice(0, 8),
    );
  } catch { /* ignore */ }
  console.log(g(`  Found ${flyerLinks.length} flyer tile link(s)`));

  // Extract leaflet ID from first URL: /de-DE/{LEAFLET_ID}/ar/{STORE_ID}
  const viewerUrl = flyerLinks.find((l) => l.includes('leaflets.kaufland.com'))?.split('?')[0] ?? '';
  const leafletIdMatch = viewerUrl.match(/leaflets\.kaufland\.com\/[^/]+\/([^/]+)\/ar/);
  const storeIdMatch   = viewerUrl.match(/\/ar\/(\d+)/);
  const leafletId = leafletIdMatch?.[1] ?? '';
  const storeId   = storeIdMatch?.[1] ?? '0';

  console.log(g(`  Leaflet ID : ${leafletId}`));
  console.log(g(`  Store ID   : ${storeId}`));
  console.log(g(`  Viewer URL : ${viewerUrl}`));

  // ══════════════════════════════════════════════════════════════════════════
  //  PHASE 1 — Probe endpoints.leaflets.schwarz/v4/ directly
  // ══════════════════════════════════════════════════════════════════════════
  section('Phase 1 · endpoints.leaflets.schwarz/v4/ — API Probe');

  // Common endpoint patterns for Schwarz Group leaflet viewers
  const endpointCandidates = [
    `https://endpoints.leaflets.schwarz/v4/flyer/${leafletId}`,
    `https://endpoints.leaflets.schwarz/v4/flyer/${leafletId}/pdf`,
    `https://endpoints.leaflets.schwarz/v4/flyer/${leafletId}/download`,
    `https://endpoints.leaflets.schwarz/v4/publications/${leafletId}`,
    `https://endpoints.leaflets.schwarz/v4/catalog/${leafletId}`,
    `https://endpoints.leaflets.schwarz/v4/leaflet/${leafletId}`,
    `https://endpoints.leaflets.schwarz/v4/leaflet?id=${leafletId}`,
    `https://endpoints.leaflets.schwarz/v4/flyer?id=${leafletId}&store=${storeId}`,
  ];

  const apiResults: Record<string, { status: number; body: string }> = {};

  for (const url of endpointCandidates) {
    try {
      const result = await httpGet(url, {
        'Referer': viewerUrl,
        'Origin': 'https://leaflets.kaufland.com',
      });
      apiResults[url] = result;
      const statusColor = result.status < 300 ? g : result.status < 400 ? y : d;
      console.log(`  [${statusColor(String(result.status))}] ${trunc(url)}`);
      if (result.status < 300 && result.body) {
        console.log(`         ${d(trunc(result.body, 300))}`);
      }
    } catch (err) {
      console.log(`  [${d('ERR')}] ${trunc(url)} — ${err}`);
    }
  }

  // Save results
  fs.writeFileSync(path.join(__dirname, '../kaufland-api-probe.json'), JSON.stringify(apiResults, null, 2));
  console.log(d('\n  Saved → kaufland-api-probe.json'));

  // ══════════════════════════════════════════════════════════════════════════
  //  PHASE 2 — Viewer page: full render + download button hunt
  // ══════════════════════════════════════════════════════════════════════════
  section(`Phase 2 · Viewer: ${viewerUrl}`);

  // Navigate viewer and wait a long time for the SPA to fully mount
  await page.goto(viewerUrl, { waitUntil: 'domcontentloaded', timeout: TIMEOUT });
  await page.waitForTimeout(6_000); // Schwarz viewer SPA needs ~4-6 s to fully render
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => null);
  await page.waitForTimeout(2_000);

  console.log(`  Final URL : ${b(page.url())}`);
  console.log(`  Title     : ${await page.title()}`);

  // All network calls made by the viewer
  section('Phase 2 · All API calls captured from viewer');
  const viewerApis = apiResponses.filter(
    (r) => r.url.includes('leaflets') || r.url.includes('schwarz'),
  );
  for (const r of viewerApis) {
    const sc = r.status < 300 ? g : y;
    console.log(`  [${sc(String(r.status))}] ${trunc(r.url)}`);
    if (r.body && r.body.length < 800 && r.status < 300) {
      console.log(`         ${d(trunc(r.body, 400))}`);
    }
  }

  // Also show all request URLs to schwarz endpoints
  section('Phase 2 · All request URLs to *.schwarz / *leaflets*');
  Array.from(new Set(allUrls))
    .filter((u) => u.includes('schwarz') || u.includes('leaflets'))
    .filter((u) => !u.includes('cookielaw'))
    .forEach((u) => console.log(`  ${d(trunc(u))}`));

  // ── Download button hunt ──────────────────────────────────────────────────
  section('Phase 2 · Download Button Hunt (thorough)');

  // 1. Check ALL elements including those with data-* download attrs
  const allDownloadEls = await page.evaluate(() => {
    type El = { tag: string; id: string; cls: string; text: string; href: string; attrs: string; html: string };
    const out: El[] = [];
    const re = /(download|herunterladen|pdf|speichern|export)/i;

    document.querySelectorAll('*').forEach((el) => {
      const text = ((el.textContent ?? '') + ' ' + (el.getAttribute('aria-label') ?? '')).trim();
      const href = (el as HTMLAnchorElement).href ?? '';
      const allAttrs = Array.from(el.attributes).map((a) => `${a.name}="${a.value}"`).join(' ').slice(0, 150);

      const isInteractive = ['A', 'BUTTON', 'INPUT'].includes(el.tagName) || el.getAttribute('role') === 'button';
      const hasDownloadText = re.test(text);
      const hasDownloadAttr = el.hasAttribute('download') || allAttrs.toLowerCase().includes('download');
      const hasPdfHref = href.includes('.pdf') || href.includes('/download');

      if (isInteractive && (hasDownloadText || hasDownloadAttr || hasPdfHref)) {
        out.push({
          tag: el.tagName,
          id: el.id ?? '',
          cls: el.className?.toString().slice(0, 80) ?? '',
          text: text.slice(0, 100),
          href,
          attrs: allAttrs,
          html: el.outerHTML.slice(0, 300),
        });
      }
    });
    return out.slice(0, 10);
  }).catch(() => [] as { tag: string; id: string; cls: string; text: string; href: string; attrs: string; html: string }[]);

  if (allDownloadEls.length > 0) {
    for (const el of allDownloadEls) {
      console.log(`\n  ${g('●')} <${el.tag}> id="${el.id}"`);
      console.log(`     text : "${el.text}"`);
      console.log(`     href : ${el.href || d('(none)')}`);
      console.log(`     HTML : ${d(trunc(el.html, 220))}`);
    }
  } else {
    console.log(y('  ⚠  No download elements found in main frame'));
  }

  // 2. Check for toolbar / header buttons (viewer likely has a top bar)
  section('Phase 2 · Toolbar / Header Buttons (all buttons visible)');
  const toolbarBtns = await page.evaluate(() => {
    type B = { tag: string; id: string; cls: string; text: string; title: string; ariaLabel: string; html: string };
    const out: B[] = [];
    document.querySelectorAll('header *, [class*="toolbar"] *, [class*="header"] *, [class*="nav"] *, [class*="bar"] *').forEach((el) => {
      if (!['A', 'BUTTON', 'INPUT', 'SPAN', 'DIV'].includes(el.tagName)) return;
      if (el.querySelectorAll('*').length > 5) return; // skip containers
      const text = (el.textContent ?? '').trim();
      const ariaLabel = el.getAttribute('aria-label') ?? '';
      const title = el.getAttribute('title') ?? '';
      if (text || ariaLabel || title) {
        out.push({ tag: el.tagName, id: el.id, cls: el.className?.toString().slice(0, 60) ?? '',
                   text: text.slice(0, 60), title, ariaLabel, html: el.outerHTML.slice(0, 200) });
      }
    });
    return out.slice(0, 20);
  }).catch(() => [] as { tag: string; id: string; cls: string; text: string; title: string; ariaLabel: string; html: string }[]);

  if (toolbarBtns.length > 0) {
    for (const btn of toolbarBtns) {
      const label = btn.text || btn.ariaLabel || btn.title;
      console.log(`  ${d('●')} <${btn.tag}> id="${btn.id}" text="${label}" ${d(trunc(btn.html, 120))}`);
    }
  } else {
    console.log(y('  ⚠  No toolbar buttons found'));
    console.log(d('  Dumping ALL button/anchor elements:'));
    const allBtns = await page.evaluate(() =>
      Array.from(document.querySelectorAll('button, a[href], [role="button"]'))
        .map((el) => `<${el.tagName}> id="${el.id}" cls="${el.className?.toString().slice(0,40) ?? ''}" text="${(el.textContent ?? '').trim().slice(0,50)}"`)
        .slice(0, 30),
    ).catch(() => [] as string[]);
    allBtns.forEach((s) => console.log(`    ${d(s)}`));
  }

  // Screenshot
  const shot = path.join(__dirname, '../kaufland-viewer.png');
  await page.screenshot({ path: shot, fullPage: false });
  console.log(g(`\n  📸 Screenshot → kaufland-viewer.png`));

  // ══════════════════════════════════════════════════════════════════════════
  //  PHASE 3 — Click download
  // ══════════════════════════════════════════════════════════════════════════
  section('Phase 3 · Download Intercept');

  const dlBtnSelectors = [
    '#modDownloadPdfBtn', '#modDownloadPdfListBtn', '#downloadBtn',
    '[data-testid*="download"]', '[aria-label*="ownload"]', '[aria-label*="PDF"]',
    '[title*="ownload"]', '[title*="PDF"]',
    'a[href*=".pdf"]', 'a[download]',
  ];

  let clicked = false;
  for (const sel of dlBtnSelectors) {
    const el = page.locator(sel).first();
    if (await el.isVisible({ timeout: 1_000 }).catch(() => false)) {
      console.log(g(`  Found: ${sel}`));
      try {
        const dlPromise = page.waitForEvent('download', { timeout: 8_000 });
        await el.click();
        const dl = await dlPromise;
        console.log(g(`\n  ✅ Download intercepted!`));
        console.log(`     URL      : ${b(dl.url())}`);
        console.log(`     Filename : ${dl.suggestedFilename()}`);
        await dl.cancel();
        clicked = true;
        break;
      } catch {
        console.log(y(`  ⚠  Clicked ${sel} but no download event`));
        if (page.url().match(/\.pdf($|\?)/i)) {
          console.log(g(`  ✅ Navigated to PDF: ${page.url()}`));
          clicked = true; break;
        }
      }
    }
  }

  if (!clicked) {
    console.log(y('  ⚠  Could not find download button — check kaufland-viewer.png'));
    console.log(d('  Try clicking the "..." or menu icon in the viewer toolbar manually'));
  }

  // ── PDF URL from captured API responses ──────────────────────────────────
  section('Summary · PDF / Download URLs seen in network traffic');
  Array.from(new Set(allUrls))
    .filter((u) => u.match(/\.pdf($|\?|#)/i) || u.includes('/download') || u.includes('pdf'))
    .forEach((u) => console.log(`  ${g('●')} ${u}`));

  // Save full dump
  fs.writeFileSync(
    path.join(__dirname, '../kaufland-network.json'),
    JSON.stringify({
      flyerLinks, leafletId, storeId, viewerUrl,
      apiResponses: apiResponses.map((r) => ({ url: r.url, status: r.status, body: r.body.slice(0, 1000) })),
      allUrls: Array.from(new Set(allUrls)),
    }, null, 2),
  );
  console.log(g('\n  ✅ kaufland-network.json saved'));

  await browser.close();
})();
