/**
 * Deep inspect of the Zeeman Turnpages iframe viewer to find the PDF URL.
 * Turnpages uses an init XML config — we need to find the PDF path from it.
 */
import { chromium, type Page, type Request, type Response } from 'playwright';

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
               '(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  });

  const allRequests: string[] = [];
  const allResponses: Array<{ url: string; ct: string }> = [];

  const page = await context.newPage();

  page.on('request', (req: Request) => allRequests.push(req.url()));
  page.on('response', (res: Response) => {
    allResponses.push({ url: res.url(), ct: res.headers()['content-type'] ?? '' });
  });

  console.log('Loading main page...');
  await page.goto('https://www.zeeman.com/de-de/uber-zeeman/prospekt', {
    waitUntil: 'domcontentloaded', timeout: 30000,
  });
  await page.waitForTimeout(5000);

  // Get all iframes
  const iframeUrls = await page.evaluate(() =>
    Array.from(document.querySelectorAll('iframe'))
      .map(f => ({ src: f.src, id: f.id, name: f.name })),
  );
  console.log('\nIframes:', JSON.stringify(iframeUrls, null, 2));

  // Find the Turnpages iframe specifically
  const turnpagesFrame = page.frames().find(f => f.url().includes('turnpages.com'));
  if (turnpagesFrame) {
    console.log(`\nTurnpages frame found: ${turnpagesFrame.url()}`);

    // Wait a bit more for the frame to load
    await page.waitForTimeout(3000);

    // Get all anchors in the frame
    const frameAnchors = await turnpagesFrame.evaluate(() =>
      Array.from(document.querySelectorAll('a[href]'))
        .map(a => ({ href: (a as HTMLAnchorElement).href, text: a.textContent?.trim(), id: a.id })),
    ).catch(() => []);
    console.log('\nTurnpages frame anchors:', JSON.stringify(frameAnchors.slice(0, 20), null, 2));

    // Get all elements (buttons, links, etc.) that might be the download button
    const allElements = await turnpagesFrame.evaluate(() => {
      const els: Array<{ tag: string; id: string; cls: string; href: string; onclick: string; title: string }> = [];
      for (const el of Array.from(document.querySelectorAll('[id*="download"], [id*="pdf"], [class*="download"], [class*="pdf"], [onclick*="pdf"], [onclick*="download"]'))) {
        els.push({
          tag: el.tagName,
          id: el.id,
          cls: el.className,
          href: (el as HTMLAnchorElement).href ?? '',
          onclick: el.getAttribute('onclick') ?? '',
          title: el.getAttribute('title') ?? '',
        });
      }
      return els;
    }).catch(() => []);
    console.log('\nTurnpages download elements:', JSON.stringify(allElements, null, 2));

    // Get page source excerpt (script tags for PDF path)
    const scripts = await turnpagesFrame.evaluate(() =>
      Array.from(document.querySelectorAll('script'))
        .map(s => s.textContent ?? '')
        .filter(t => t.includes('pdf') || t.includes('PDF') || t.includes('download')),
    ).catch(() => [] as string[]);
    if (scripts.length > 0) {
      console.log('\nTurnpages scripts mentioning PDF:');
      scripts.forEach(s => console.log(s.slice(0, 500)));
    }

    // Grab body HTML snippet
    const bodyHtml = await turnpagesFrame.evaluate(() =>
      (document.body?.innerHTML ?? '').slice(0, 3000),
    ).catch(() => '');
    console.log('\nTurnpages body HTML (first 3000 chars):');
    console.log(bodyHtml);
  } else {
    console.log('\nNo Turnpages frame found in page.frames()');
    console.log('Available frames:', page.frames().map(f => f.url()));
  }

  // Filter all network requests for PDF or Turnpages patterns
  const turnpagesRequests = allRequests.filter(u =>
    u.includes('turnpages') || u.includes('.pdf') || u.includes('.xml'),
  );
  console.log('\nAll Turnpages/PDF network requests:');
  [...new Set(turnpagesRequests)].forEach(u => console.log(' ', u));

  await browser.close();
}

main().catch(console.error);
