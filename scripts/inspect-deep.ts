/**
 * Deep inspection of pages that "have brochure text" but no clear PDF links.
 * Dumps all anchor hrefs + network requests for PDF/brochure patterns.
 */
import { chromium, Page, Request } from 'playwright';

const TARGETS: Array<{ retailer: string; url: string }> = [
  { retailer: 'aldi-sued (at/hofer)', url: 'https://www.hofer.at/de/aktionen/folder.html' },
  { retailer: 'aldi-sued (ch)', url: 'https://www.aldi-suisse.ch/de/angebote' },
  { retailer: 'aldi-sued (gb)', url: 'https://www.aldi.co.uk/specialbuys/leaflet' },
  { retailer: 'alnatura-de', url: 'https://www.alnatura.de/de-de/angebote/' },
  { retailer: 'tedi-de', url: 'https://www.tedi.com/prospekt' },
  { retailer: 'tegut-de', url: 'https://www.tegut.com/angebote-produkte/angebote.html' },
  { retailer: 'rossmann-de', url: 'https://www.rossmann.de/de/angebote/prospekte' },
];

const BROCHURE_KEYWORDS = ['pdf', 'prospekt', 'flyer', 'folder', 'leaflet', 'catalog',
  'katalog', 'epaper', 'publitas', 'tjek', '1kcloud', 'issuu', 'yumpu', 'fliphtml',
  'schwarz', 'download', '.pdf', 'brochure', 'angebot'];

async function deepInspect(page: Page, retailer: string, url: string) {
  const networkRequests: string[] = [];

  page.on('request', (req: Request) => {
    const u = req.url().toLowerCase();
    if (BROCHURE_KEYWORDS.some(k => u.includes(k))) {
      networkRequests.push(req.url());
    }
  });

  console.log(`\n${'─'.repeat(70)}`);
  console.log(`[${retailer}] ${url}`);
  console.log('─'.repeat(70));

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(4000);

    // All hrefs
    const allHrefs: string[] = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a[href]'))
        .map(a => (a as HTMLAnchorElement).href)
        .filter(h => h.startsWith('http'))
    );

    const interesting = allHrefs.filter(h =>
      BROCHURE_KEYWORDS.some(k => h.toLowerCase().includes(k))
    );

    // Iframe srcs (some use embedded viewers)
    const iframes: string[] = await page.evaluate(() =>
      Array.from(document.querySelectorAll('iframe[src]'))
        .map(f => (f as HTMLIFrameElement).src)
    );

    // Meta og:image or og:url (sometimes points to catalog)
    const metaOg: string[] = await page.evaluate(() =>
      Array.from(document.querySelectorAll('meta[property^="og:"]'))
        .map(m => `${m.getAttribute('property')}: ${m.getAttribute('content')}`)
    );

    // Page visible text excerpt (first 600 chars)
    const text: string = await page.evaluate(() =>
      (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 600)
    );

    if (interesting.length > 0) {
      console.log(`  Brochure-related anchors (${interesting.length}):`);
      [...new Set(interesting)].slice(0, 10).forEach(h => console.log(`    ${h}`));
    } else {
      console.log(`  No brochure-related anchors found`);
      console.log(`  All anchors (first 10): ${allHrefs.slice(0, 10).join('\n    ')}`);
    }

    if (iframes.length > 0) {
      console.log(`  Iframes: ${iframes.join(', ')}`);
    }

    if (networkRequests.length > 0) {
      console.log(`  Network requests matching brochure patterns:`);
      [...new Set(networkRequests)].slice(0, 10).forEach(r => console.log(`    ${r}`));
    }

    if (metaOg.length > 0) {
      console.log(`  OG meta: ${metaOg.slice(0, 3).join(' | ')}`);
    }

    console.log(`  Page text: "${text}"`);

  } catch (err) {
    console.log(`  ERROR: ${String(err).split('\n')[0]}`);
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  });

  for (const { retailer, url } of TARGETS) {
    const page = await context.newPage();
    await deepInspect(page, retailer, url);
    await page.close();
  }

  await browser.close();
}

main().catch(console.error);
