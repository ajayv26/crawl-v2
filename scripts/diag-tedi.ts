import { chromium } from 'playwright';
import { newStealthContext } from '../src/primitives/stealth';

void (async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await newStealthContext(browser);
  const page = await ctx.newPage();

  await page.goto('https://www.tedi.com/prospekt', { waitUntil: 'domcontentloaded', timeout: 35000 });
  await page.waitForTimeout(8000);

  const result = await page.evaluate(() => {
    const allHrefs = Array.from(document.querySelectorAll('a[href]'))
      .map(a => ({ text: (a.textContent ?? '').trim().slice(0, 40), href: (a as HTMLAnchorElement).href }))
      .filter(a => !a.href.startsWith('data:'));

    const prospektSection = document.querySelector('#prospekte, .prospekt, [class*="prospekt"], [id*="prospekt"], [class*="brochure"]');
    const bodyText = (document.body.textContent ?? '').slice(0, 2000);

    return { allHrefs, prospektSectionHtml: prospektSection?.outerHTML?.slice(0, 500) ?? null, bodyText };
  });

  console.log('=== All hrefs ===');
  result.allHrefs.forEach(a => console.log(`  [${a.text}] → ${a.href}`));
  console.log('\n=== Prospekt section HTML ===', result.prospektSectionHtml);
  console.log('\n=== Body text (first 2000 chars) ===\n', result.bodyText);

  await browser.close();
})();
