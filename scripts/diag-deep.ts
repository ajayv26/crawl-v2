import { chromium } from 'playwright';

async function inspect(url: string, label: string): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  });
  const page = await ctx.newPage();
  console.log(`\n=== ${label} ===`);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 35000 });
    await page.waitForTimeout(3000);

    // Click common cookie accept buttons
    await page.evaluate(() => {
      const sels = [
        '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
        '[id*="accept"][id*="cookie"]',
        '[class*="accept-all"]',
        'button[aria-label*="Accept"]',
        '#acceptAllButton',
        '.cookie-accept',
      ];
      for (const s of sels) {
        const el = document.querySelector<HTMLElement>(s);
        if (el) { el.click(); return; }
      }
    }).catch(() => undefined);

    await page.waitForTimeout(2000);

    const result = await page.evaluate(() => {
      const finalUrl = window.location.href;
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
      return { finalUrl, hrefs, iframeSrcs, pdfsInScripts };
    });

    console.log('Final URL:', result.finalUrl);
    console.log(`HREFS (${result.hrefs.length}):`);
    result.hrefs.slice(0, 20).forEach(h => console.log('  ' + h));
    console.log(`IFRAMES (${result.iframeSrcs.length}):`);
    result.iframeSrcs.forEach(s => console.log('  ' + s));
    console.log(`PDFs in scripts (${result.pdfsInScripts.length}):`);
    result.pdfsInScripts.forEach(p => console.log('  ' + p));
  } catch (e) {
    const msg = e instanceof Error ? e.message.split('\n')[0] : String(e);
    console.log('ERROR:', msg);
  } finally {
    await browser.close();
  }
}

void (async () => {
  const target = process.argv[2];
  const label = process.argv[3] ?? target;
  if (!target) {
    console.error('Usage: ts-node scripts/diag-deep.ts <url> [label]');
    process.exit(1);
  }
  await inspect(target, label);
})();
