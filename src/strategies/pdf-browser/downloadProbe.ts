import type { Frame, Page } from 'playwright';

export interface DownloadProbeResult {
  readonly title: string | null;
  readonly hasDownloadButton: boolean;
  readonly pdfUrl: string | null;
}

// Generic page filenames that carry no identity — use parent directory instead.
const GENERIC_FILENAMES = /^(index\.html?|default\.html?|home\.html?|katalog\.html?|blaetterkatalog\.php)$/i;

export function slugFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments.at(-1) ?? '';
    const chosen = GENERIC_FILENAMES.test(last) ? (segments.at(-2) ?? last) : last;
    if (chosen) {
      return chosen.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
    }
  } catch {
    // fallback below
  }

  return url.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 80) || 'unknown';
}

function toAbsoluteUrl(rawUrl: string, baseUrl: string): string {
  try {
    return new URL(rawUrl, baseUrl).toString();
  } catch {
    return rawUrl;
  }
}

export async function scanPageForPdfDownload(
  page: Page | Frame,
  flyerPageUrl: string,
): Promise<DownloadProbeResult> {
  const probe = await page.evaluate(() => {
    const keywordRegex =
      /(download|herunterladen|descargar|telecharger|t[ée]l[ée]charger|scarica|letolt|let[oö]lt|pdf)/i;

    const nodes = Array.from(document.querySelectorAll('a, button, [role="button"]'));
    let hasDownloadButton = false;
    let pdfCandidate: string | null = null;

    for (const node of nodes) {
      // Use the browser-resolved .href property (respects <base> tags) rather than
      // the raw getAttribute('href') which may be relative.
      const href =
        (node as HTMLAnchorElement).href ||
        node.getAttribute('href') ||
        node.getAttribute('data-href');

      // Check the `download` attribute separately: its presence (regardless of value)
      // means this is a download link, but its value (often a filename like "bk_.pdf")
      // must NOT be included in keyword matching — it would match /pdf/ on every PDF link.
      const hasDownloadAttr = node.hasAttribute('download');

      const text = [
        node.textContent,
        node.getAttribute('aria-label'),
        node.getAttribute('title'),
      ]
        .filter((value): value is string => Boolean(value))
        .join(' ')
        .toLowerCase();

      if (hasDownloadAttr) {
        // A `download` attribute means this is a download link, but we don't pick the
        // PDF candidate here — its filename (e.g. "bk_.pdf") would match /pdf/ and we'd
        // grab a partial PDF before we can prefer complete.pdf via the two-pass scan below.
        hasDownloadButton = true;
      }

      if (keywordRegex.test(text)) {
        hasDownloadButton = true;
        // Match .pdf URLs and also .ashx endpoints (iPaper's GetPDF.ashx handler)
        if (href && (/\.pdf([?#].*)?$/i.test(href) || /GetPDF\.ashx/i.test(href))) {
          pdfCandidate = href;
          break;
        }
      }
    }

    if (!pdfCandidate) {
      // Two-pass scan: prefer "complete" PDFs (full brochure) over partial ones
      // (e.g. Rossmann serves bk_.pdf/bk_1.pdf per side + complete.pdf for all).
      // Use .href (browser-resolved absolute URL) not getAttribute('href').
      const allPdfAnchors = Array.from(document.querySelectorAll('a[href]'))
        .map(a => (a as HTMLAnchorElement).href || a.getAttribute('href') || '')
        .filter(h => /\.pdf([?#].*)?$/i.test(h));
      pdfCandidate =
        allPdfAnchors.find(h => /complete/i.test(h)) ?? allPdfAnchors[0] ?? null;
    }

    if (!pdfCandidate) {
      const scripts = Array.from(document.querySelectorAll('script'));
      for (const script of scripts) {
        const content = script.textContent ?? '';
        const match = content.match(/https?:\/\/[^"'\\s]+\.pdf(?:\?[^"'\\s]*)?/i);
        if (match?.[0]) {
          pdfCandidate = match[0];
          break;
        }
      }
    }

    const titleNode =
      document.querySelector('h1') ??
      document.querySelector('[class*="title"]') ??
      document.querySelector('[class*="heading"]');

    return {
      hasDownloadButton,
      pdfCandidate,
      title: titleNode?.textContent?.trim() ?? null,
    };
  });

  return {
    title: probe.title,
    hasDownloadButton: probe.hasDownloadButton,
    pdfUrl: probe.pdfCandidate ? toAbsoluteUrl(probe.pdfCandidate, flyerPageUrl) : null,
  };
}