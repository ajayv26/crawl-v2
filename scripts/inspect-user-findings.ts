/**
 * Validates user-reported brochure techniques for:
 *  - zeeman.com  (/de-de/uber-zeeman/prospekt)  — PDF viewer in Chrome
 *  - action.com  (/de-de/prospekt/)             — sub-window with download button
 *  - mac-geiz.de (/prospekte)                   — Publitas link in DOM href
 *  - rossmann.de (/de/kataloge/angebote/index.html) — SVG download button
 *
 * For each page we capture:
 *   1. All anchor hrefs matching brochure patterns
 *   2. Network requests (intercepted) matching PDF/viewer patterns
 *   3. Iframes
 *   4. Any elements matching the SVG download icon (rossmann)
 *   5. Page text excerpt
 */
import { chromium, type Page, type Request, type Response } from 'playwright';

interface PageReport {
  label: string;
  url: string;
  anchors: string[];
  networkPdf: string[];
  networkViewer: string[];
  iframes: string[];
  downloadButtons: string[];
  publitasLinks: string[];
  pageText: string;
  finalUrl: string;
}

const BROCHURE_KW = [
  'pdf', 'prospekt', 'flyer', 'folder', 'leaflet', 'catalog', 'katalog',
  'brochure', 'download', 'publitas', 'epaper', 'issuu', 'yumpu', 'fliphtml',
  'tjek', '1kcloud', 'viewer', '.pdf',
];

async function inspect(page: Page, label: string, url: string): Promise<PageReport> {
  const networkPdf: string[] = [];
  const networkViewer: string[] = [];

  page.on('request', (req: Request) => {
    const u = req.url();
    if (u.toLowerCase().includes('.pdf')) networkPdf.push(u);
    else if (BROCHURE_KW.some(k => u.toLowerCase().includes(k))) networkViewer.push(u);
  });
  page.on('response', (res: Response) => {
    const u = res.url();
    const ct = res.headers()['content-type'] ?? '';
    if (ct.includes('pdf') || u.toLowerCase().includes('.pdf')) {
      if (!networkPdf.includes(u)) networkPdf.push(u);
    }
  });

  console.log(`\n${'═'.repeat(72)}`);
  console.log(`[${label}]`);
  console.log(`URL: ${url}`);
  console.log('═'.repeat(72));

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 35000 });
    // Wait for JS to settle and lazy content to load
    await page.waitForTimeout(4000);

    const finalUrl = page.url();
    if (finalUrl !== url) console.log(`  Redirected → ${finalUrl}`);

    // All anchors matching brochure keywords
    const anchors: string[] = await page.evaluate((kws: string[]) => {
      return Array.from(document.querySelectorAll('a[href]'))
        .map(a => (a as HTMLAnchorElement).href)
        .filter(h => h.startsWith('http') && kws.some(k => h.toLowerCase().includes(k)));
    }, BROCHURE_KW);

    // Publitas-specific links
    const publitasLinks: string[] = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('a[href]'))
        .map(a => (a as HTMLAnchorElement).href)
        .filter(h => h.includes('publitas') || h.includes('view.publitas'));
    });

    // Iframes
    const iframes: string[] = await page.evaluate(() =>
      Array.from(document.querySelectorAll('iframe[src], iframe[data-src]'))
        .map(f => (f as HTMLIFrameElement).src || f.getAttribute('data-src') || '')
        .filter(Boolean),
    );

    // Download buttons — look for buttons/links with download-related text or SVG download icon
    const downloadButtons: string[] = await page.evaluate(() => {
      const results: string[] = [];
      const re = /(download|herunterladen|télécharger|descargar|scarica|pdf|prospekt)/i;
      for (const el of Array.from(document.querySelectorAll('a, button, [role="button"]'))) {
        const text = [
          el.textContent ?? '',
          el.getAttribute('aria-label') ?? '',
          el.getAttribute('title') ?? '',
          el.getAttribute('href') ?? '',
        ].join(' ').trim();
        if (!re.test(text)) continue;
        const href = (el as HTMLAnchorElement).href ?? '';
        const tag = el.tagName.toLowerCase();
        results.push(`${tag} | text="${(el.textContent ?? '').trim().slice(0, 60)}" | href="${href}"`);
      }
      // Also check for SVG-containing download links (like Rossmann)
      for (const svg of Array.from(document.querySelectorAll('svg'))) {
        const parent = svg.closest('a, button');
        if (!parent) continue;
        const href = (parent as HTMLAnchorElement).href ?? '';
        const pathData = svg.querySelector('path')?.getAttribute('d') ?? '';
        results.push(`svg-parent=${parent.tagName} | href="${href}" | path="${pathData.slice(0, 80)}"`);
      }
      return results;
    });

    const pageText: string = await page.evaluate(() =>
      (document.body.innerText ?? '').replace(/\s+/g, ' ').slice(0, 400),
    );

    // Print results immediately
    console.log(`  Final URL : ${finalUrl}`);
    if (anchors.length > 0) {
      console.log(`  Brochure anchors (${anchors.length}):`);
      [...new Set(anchors)].slice(0, 10).forEach(h => console.log(`    ${h}`));
    } else {
      console.log(`  No brochure anchors found`);
    }
    if (publitasLinks.length > 0) {
      console.log(`  Publitas links:`);
      publitasLinks.slice(0, 5).forEach(h => console.log(`    ${h}`));
    }
    if (iframes.length > 0) {
      console.log(`  Iframes: ${iframes.join(' | ')}`);
    }
    if (downloadButtons.length > 0) {
      console.log(`  Download buttons/links (${downloadButtons.length}):`);
      [...new Set(downloadButtons)].slice(0, 8).forEach(b => console.log(`    ${b}`));
    }
    if (networkPdf.length > 0) {
      console.log(`  Network PDF requests (${networkPdf.length}):`);
      [...new Set(networkPdf)].slice(0, 5).forEach(r => console.log(`    ${r}`));
    }
    if (networkViewer.length > 0) {
      console.log(`  Network viewer requests (${networkViewer.length}):`);
      [...new Set(networkViewer)].slice(0, 5).forEach(r => console.log(`    ${r}`));
    }
    console.log(`  Page text: "${pageText}"`);

    return { label, url, anchors, networkPdf, networkViewer, iframes,
      downloadButtons, publitasLinks, pageText, finalUrl };
  } catch (err) {
    console.log(`  ERROR: ${String(err).split('\n')[0]}`);
    return { label, url, anchors: [], networkPdf: [], networkViewer: [],
      iframes: [], downloadButtons: [], publitasLinks: [], pageText: '', finalUrl: url };
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
               '(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  });

  const targets = [
    { label: 'zeeman (prospekt page)', url: 'https://www.zeeman.com/de-de/uber-zeeman/prospekt' },
    { label: 'action (listing page)',  url: 'https://www.action.com/de-de/' },
    { label: 'action (prospekt page)', url: 'https://www.action.com/de-de/prospekt/' },
    { label: 'mac-geiz (prospekte)',   url: 'https://www.mac-geiz.de/prospekte' },
    { label: 'rossmann (kataloge)',    url: 'https://www.rossmann.de/de/kataloge/angebote/index.html' },
    { label: 'rossmann (prospekte)',   url: 'https://www.rossmann.de/de/angebote/prospekte' },
  ];

  for (const t of targets) {
    const page = await context.newPage();
    await inspect(page, t.label, t.url);
    await page.close();
  }

  await browser.close();
}

main().catch(console.error);
