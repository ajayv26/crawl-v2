import { chromium } from 'playwright';

async function inspect(url: string, label: string): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  });
  const page = await ctx.newPage();
  console.log(`\n=== ${label} ===`);
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 40000 });
    const result = await page.evaluate(() => {
      const hrefs = Array.from(document.querySelectorAll('a[href]'))
        .map(a => (a as HTMLAnchorElement).href)
        .filter(h => h && !h.startsWith('javascript') && !h.startsWith('data:'));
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
      return { hrefs, pdfsInScripts };
    });
    console.log('HREFS (' + result.hrefs.length + '):');
    result.hrefs.slice(0, 30).forEach(h => console.log('  ' + h));
    console.log('PDFs in scripts (' + result.pdfsInScripts.length + '):');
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
    console.error('Usage: ts-node scripts/diag-pages.ts <url> [label]');
    process.exit(1);
  }
  await inspect(target, label);
})();
