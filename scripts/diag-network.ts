import { chromium } from 'playwright';

async function inspect(url: string, label: string): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  });
  const page = await ctx.newPage();

  const apiCalls: string[] = [];
  page.on('request', req => {
    const u = req.url();
    // Capture XHR/fetch and interesting third-party domains
    if (req.resourceType() === 'xhr' || req.resourceType() === 'fetch' ||
        u.includes('tjek') || u.includes('1kcloud') || u.includes('publitas') ||
        u.includes('pdf') || u.includes('epaper') || u.includes('catalog')) {
      apiCalls.push(`[${req.resourceType()}] ${u}`);
    }
  });

  console.log(`\n=== ${label} ===`);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 35000 });
    await page.waitForTimeout(5000);
    console.log('Final URL:', page.url());
    console.log(`\nAPI/XHR calls (${apiCalls.length}):`);
    apiCalls.slice(0, 40).forEach(c => console.log('  ' + c));
  } catch (e) {
    const msg = e instanceof Error ? e.message.split('\n')[0] : String(e);
    console.log('ERROR:', msg);
    console.log(`API calls so far (${apiCalls.length}):`);
    apiCalls.forEach(c => console.log('  ' + c));
  } finally {
    await browser.close();
  }
}

void (async () => {
  const target = process.argv[2];
  const label = process.argv[3] ?? target;
  if (!target) { console.error('Usage: ts-node scripts/diag-network.ts <url> [label]'); process.exit(1); }
  await inspect(target, label);
})();
