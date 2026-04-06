import type { Page } from 'playwright';

export interface DownloadProbeResult {
  readonly title: string | null;
  readonly hasDownloadButton: boolean;
  readonly pdfUrl: string | null;
}

export function slugFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const lastSegment = segments.at(-1);
    if (lastSegment) {
      return lastSegment.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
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
  page: Page,
  flyerPageUrl: string,
): Promise<DownloadProbeResult> {
  const probe = await page.evaluate(() => {
    const keywordRegex =
      /(download|herunterladen|descargar|telecharger|t[ée]l[ée]charger|scarica|letolt|let[oö]lt|pdf)/i;

    const nodes = Array.from(document.querySelectorAll('a, button, [role="button"]'));
    let hasDownloadButton = false;
    let pdfCandidate: string | null = null;

    for (const node of nodes) {
      const text = [
        node.textContent,
        node.getAttribute('aria-label'),
        node.getAttribute('title'),
        node.getAttribute('download'),
      ]
        .filter((value): value is string => Boolean(value))
        .join(' ')
        .toLowerCase();

      const href = node.getAttribute('href') ?? node.getAttribute('data-href');
      const looksLikeDownloadControl = keywordRegex.test(text);
      if (looksLikeDownloadControl) {
        hasDownloadButton = true;
        if (href && /\.pdf([?#].*)?$/i.test(href)) {
          pdfCandidate = href;
          break;
        }
      }
    }

    if (!pdfCandidate) {
      for (const anchor of Array.from(document.querySelectorAll('a[href]'))) {
        const href = anchor.getAttribute('href') ?? '';
        if (/\.pdf([?#].*)?$/i.test(href)) {
          pdfCandidate = href;
          break;
        }
      }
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