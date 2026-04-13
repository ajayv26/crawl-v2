/**
 * Like diag-deep but uses the same stealth context as the crawler,
 * plus captures all network requests for API/PDF discovery.
 */
import { chromium } from 'playwright';
import { newStealthContext } from '../src/primitives/stealth';

async function inspect(url: string, label: string, waitMs = 6000): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  const ctx = await newStealthContext(browser);
  const page = await ctx.newPage();

  const requests: string[] = [];
  page.on('request', req => {
    const u = req.url();
    if (!u.includes('google') && !u.includes('analytics') && !u.includes('datadoghq')) {
      requests.push(`[${req.resourceType()}] ${u}`);
    }
  });

  console.log(`\n=== ${label} (stealth, ${waitMs}ms wait) ===`);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 35000 });
    await page.waitForTimeout(waitMs);

    // Cookie consent
    await page.evaluate(() => {
      const sels = [
        '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
        '[id*="accept"][id*="cookie"]', '[class*="accept-all"]',
        'button[aria-label*="Accept"]', '#acceptAllButton', '.cookie-accept',
        '[data-testid*="accept"]', 'button[title*="Accept"]',
      ];
      for (const s of sels) {
        const el = document.querySelector<HTMLElement>(s);
        if (el) { el.click(); return; }
      }
    }).catch(() => undefined);

    await page.waitForTimeout(2000);

    const result = await page.evaluate(() => {
      const hrefs = Array.from(document.querySelectorAll('a[href]'))
        .map(a => (a as HTMLAnchorElement).href)
        .filter(h => h && !h.startsWith('javascript') && !h.startsWith('data:'));
      const iframeSrcs = Array.from(document.querySelectorAll('iframe[src]'))
        .map(f => (f as HTMLIFrameElement).src);
      const pdfsInScripts: string[] = [];
      for (const s of Array.from(document.querySelectorAll('script'))) {
        const content = s.textContent ?? '';
        const pdfRe = /https?:\/\/[^\s"'\\]+\.pdf[^\s"'\\]*/gi;
        let m: RegExpExecArray | null;
        while ((m = pdfRe.exec(content)) !== null) {
          pdfsInScripts.push(m[0]);
          if (pdfsInScripts.length >= 10) break;
        }
      }
      // Check for Nuxt data
      const nuxtKeys = Object.keys(window).filter(k => k.toLowerCase().includes('nuxt'));
      return { finalUrl: window.location.href, hrefs, iframeSrcs, pdfsInScripts, nuxtKeys };
    });

    console.log('Final URL:', result.finalUrl);
    console.log(`HREFS (${result.hrefs.length}): ${result.hrefs.slice(0, 15).join('\n  ')}`);
    console.log(`IFRAMES (${result.iframeSrcs.length}): ${result.iframeSrcs.join('\n  ')}`);
    console.log(`PDFs in scripts: ${result.pdfsInScripts.join('\n  ')}`);
    console.log(`Nuxt keys: ${result.nuxtKeys.join(', ')}`);
    console.log(`\nNETWORK (${requests.length} total — first 30):`);
    requests.slice(0, 30).forEach(r => console.log('  ' + r));
  } catch (e) {
    const msg = e instanceof Error ? e.message.split('\n')[0] : String(e);
    console.log('ERROR:', msg);
    console.log(`Requests captured (${requests.length}):`, requests.slice(0, 20).join('\n  '));
  } finally {
    await browser.close();
  }
}

void (async () => {
  const target = process.argv[2];
  const label = process.argv[3] ?? target;
  const wait = parseInt(process.argv[4] ?? '6000', 10);
  if (!target) { console.error('Usage: ts-node scripts/diag-stealth.ts <url> [label] [waitMs]'); process.exit(1); }
  await inspect(target, label, wait);
})();
