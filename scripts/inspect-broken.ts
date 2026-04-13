/**
 * Inspect broken retailer pages to determine if they have PDFs/brochures
 * or are pure ecommerce sites.
 */
import { chromium } from 'playwright';

interface SiteReport {
  retailer: string;
  url: string;
  hasPdfLinks: boolean;
  hasBrochureLinks: boolean;
  pdfLinks: string[];
  brochureLinks: string[];
  allLinks: string[];
  verdict: 'has-brochure' | 'ecommerce-only' | 'error';
  error?: string;
}

const TARGETS: Array<{ retailer: string; url: string }> = [
  { retailer: 'filiale-de (de)', url: 'https://filiale.kaufland.de/prospekte.html' },
  { retailer: 'filiale-de (cz)', url: 'https://www.kaufland.cz/nabidky/aktualni-nabidky.html' },
  { retailer: 'poco-de', url: 'https://www.poco.de/' },
  { retailer: 'aldi-sued (at/hofer)', url: 'https://www.hofer.at/de/aktionen/folder.html' },
  { retailer: 'aldi-sued (ch)', url: 'https://www.aldi-suisse.ch/de/angebote' },
  { retailer: 'aldi-sued (gb)', url: 'https://www.aldi.co.uk/offers' },
  { retailer: 'aldi-sued (hu)', url: 'https://www.aldi.hu/hu/akciok' },
  { retailer: 'aldi-sued (it)', url: 'https://www.aldi.it/volantino' },
  { retailer: 'aldi-sued (es)', url: 'https://www.aldi.es/ofertas' },
  { retailer: 'alnatura-de', url: 'https://www.alnatura.de/de-de/angebote/' },
  { retailer: 'dm-de', url: 'https://www.dm.de/service/magazin-und-prospekte' },
  { retailer: 'rossmann-de', url: 'https://www.rossmann.de/de/service/prospekte' },
  { retailer: 'tedi-de', url: 'https://www.tedi.com/prospekt' },
  { retailer: 'tegut-de', url: 'https://www.tegut.com/angebote-produkte/angebote.html' },
  { retailer: 'wasgau-de', url: 'https://www.wasgau.de/faq-bereiche/handzettel/' },
];

const PDF_PATTERNS = ['.pdf', '/pdf', 'download', '/prospekt', '/flyer', '/folder',
  '/leaflet', '/katalog', '/catalog', 'epaper', 'publitas', '1kcloud', 'tjek', 'schwarz'];

async function inspectPage(page: import('playwright').Page, retailer: string, url: string): Promise<SiteReport> {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    // Wait a bit for JS to settle
    await page.waitForTimeout(3000);

    // Collect all anchor hrefs
    const allLinks = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('a[href]'))
        .map(a => (a as HTMLAnchorElement).href)
        .filter(h => h && h.startsWith('http'));
    });

    const pdfLinks = allLinks.filter(l => l.toLowerCase().includes('.pdf'));
    const brochureLinks = allLinks.filter(l =>
      PDF_PATTERNS.some(p => l.toLowerCase().includes(p)) && !l.toLowerCase().includes('.pdf')
    );

    // Also check page text for clues
    const pageText = await page.evaluate(() => document.body.innerText.toLowerCase());
    const hasBrochureText = ['prospekt', 'flyer', 'folder', 'brochure', 'leaflet', 'katalog', 'angebote', 'pdf'].some(w => pageText.includes(w));

    const hasPdfLinks = pdfLinks.length > 0;
    const hasBrochureLinks = brochureLinks.length > 0;

    let verdict: SiteReport['verdict'] = 'ecommerce-only';
    if (hasPdfLinks || hasBrochureLinks || hasBrochureText) {
      verdict = 'has-brochure';
    }

    return {
      retailer,
      url,
      hasPdfLinks,
      hasBrochureLinks,
      pdfLinks: pdfLinks.slice(0, 5),
      brochureLinks: [...new Set(brochureLinks)].slice(0, 8),
      allLinks: allLinks.slice(0, 0), // omit - too noisy
      verdict,
    };
  } catch (err) {
    return {
      retailer,
      url,
      hasPdfLinks: false,
      hasBrochureLinks: false,
      pdfLinks: [],
      brochureLinks: [],
      allLinks: [],
      verdict: 'error',
      error: String(err).split('\n')[0],
    };
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  });

  const results: SiteReport[] = [];

  for (const { retailer, url } of TARGETS) {
    process.stdout.write(`Checking ${retailer}... `);
    const page = await context.newPage();
    const report = await inspectPage(page, retailer, url);
    await page.close();
    results.push(report);
    console.log(report.verdict.toUpperCase());
  }

  await browser.close();

  console.log('\n' + '='.repeat(80));
  console.log('RESULTS');
  console.log('='.repeat(80));

  for (const r of results) {
    console.log(`\n[${r.verdict.toUpperCase()}] ${r.retailer}`);
    console.log(`  URL: ${r.url}`);
    if (r.error) {
      console.log(`  ERROR: ${r.error}`);
    }
    if (r.pdfLinks.length > 0) {
      console.log(`  PDF links (${r.pdfLinks.length}):`);
      r.pdfLinks.forEach(l => console.log(`    ${l}`));
    }
    if (r.brochureLinks.length > 0) {
      console.log(`  Brochure-related links (${r.brochureLinks.length}):`);
      r.brochureLinks.forEach(l => console.log(`    ${l}`));
    }
  }

  console.log('\n' + '='.repeat(80));
  console.log('SUMMARY');
  console.log('='.repeat(80));
  const hasB = results.filter(r => r.verdict === 'has-brochure');
  const ecom = results.filter(r => r.verdict === 'ecommerce-only');
  const errs = results.filter(r => r.verdict === 'error');
  console.log(`Has brochure content : ${hasB.map(r => r.retailer).join(', ')}`);
  console.log(`Ecommerce only       : ${ecom.map(r => r.retailer).join(', ')}`);
  console.log(`Errors               : ${errs.map(r => r.retailer).join(', ')}`);
}

main().catch(console.error);
