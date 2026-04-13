/**
 * Strategy Auto-Discovery — Network Analyzer
 *
 * Attaches to a Playwright page BEFORE page.goto().
 * Intercepts every response and extracts DetectionSignals from:
 *   - Known API provider URL patterns
 *   - JSON response body patterns (pdfUrl, imageUrls, etc.)
 *   - Content-Type headers (application/pdf)
 */

import type { Page, Response } from 'playwright';
import type { CapturedRequest, DetectionSignal, StrategyType } from './discoveryTypes';
import { KNOWN_PROVIDERS, RESPONSE_SIGNALS } from './signals';

// 24 KB covers deeply-nested paginated responses (Bonial/Kaufda push pdfUrl past 8 KB)
const MAX_BODY_BYTES = 24576;

const SKIP_RESOURCE_TYPES = new Set([
  'image', 'font', 'stylesheet', 'media', 'websocket', 'manifest',
]);

/** Patterns whose presence in a JSON response body strongly suggests a PDF-returning API */
const PDF_BODY_PATTERNS = [
  /"(?:pdfUrl|pdf_url|pdf_download_url)"\s*:\s*"[^"]+"/i,
  /"downloadUrl"\s*:\s*"[^"]+\.pdf/i,
];

export class NetworkAnalyzer {
  private readonly _captures: CapturedRequest[] = [];
  private readonly _signals: DetectionSignal[] = [];
  private readonly _findings: string[] = [];
  /** URLs of XHR/fetch responses whose body contained a PDF field pattern */
  private readonly _bodySignalUrls: string[] = [];

  /** Must be called BEFORE page.goto() */
  attach(page: Page): void {
    page.on('response', (response: Response) => {
      void this._handleResponse(response);
    });
  }

  private async _handleResponse(response: Response): Promise<void> {
    const request = response.request();
    if (SKIP_RESOURCE_TYPES.has(request.resourceType())) return;

    const url = request.url();
    let contentType = '';
    let bodySnippet = '';

    try {
      contentType = response.headers()['content-type'] ?? '';
      const wantBody =
        contentType.includes('json') ||
        contentType.includes('text') ||
        contentType.includes('pdf');

      if (wantBody) {
        const buf = await response.body().catch(() => Buffer.alloc(0));
        bodySnippet = buf.slice(0, MAX_BODY_BYTES).toString('utf8');
      }
    } catch {
      // Response already consumed or navigation aborted
    }

    this._captures.push({
      url,
      method: request.method(),
      resourceType: request.resourceType(),
      status: response.status(),
      contentType,
      bodySnippet,
    });
  }

  /**
   * Process all captured responses and return signals + findings.
   * Resets internal state on each call so it is safe to call multiple times
   * (e.g. after the catalog page has been explored and added more responses).
   */
  analyse(): { signals: DetectionSignal[]; findings: string[] } {
    this._signals.length = 0;
    this._findings.length = 0;
    this._bodySignalUrls.length = 0;
    for (const capture of this._captures) {
      this._matchProviders(capture);
      this._matchResponseSignals(capture);
    }
    return { signals: [...this._signals], findings: [...this._findings] };
  }

  private _matchProviders(capture: CapturedRequest): void {
    // Only match provider URL patterns against API-style requests.
    // Script bundles hosted on provider CDNs (e.g. leaflets.schwarz/static/runtime.js)
    // share the same hostname as the API and would create false 0.96-weight signals.
    if (!['xhr', 'fetch', 'document'].includes(capture.resourceType)) return;

    for (const provider of KNOWN_PROVIDERS) {
      if (!provider.urlPattern.test(capture.url)) continue;
      if (provider.apiEndpointPattern && !provider.apiEndpointPattern.test(capture.url)) continue;

      // One signal per provider name regardless of how many matching URLs exist.
      // Without this, a site making 20 calls to the same API inflates the score 20×.
      if (this._signals.some((s) => s.detail.startsWith(provider.name))) continue;

      this._findings.push(`Known provider: ${provider.name} → ${this._shortUrl(capture.url)}`);
      this._signals.push({
        type: 'provider',
        strategy: provider.strategy,
        weight: provider.confidence,
        detail: `${provider.name}: ${provider.notes}`,
      });
    }
  }

  private _matchResponseSignals(capture: CapturedRequest): void {
    for (const signal of RESPONSE_SIGNALS) {
      if (signal.contentType && capture.contentType.includes(signal.contentType)) {
        // One signal per description — same content-type across multiple responses
        // (e.g. 5 application/pdf responses) would otherwise inflate scores 5×.
        if (this._signals.some((s) => s.detail === signal.description)) continue;
        this._findings.push(`${signal.description} at ${this._shortUrl(capture.url)}`);
        this._signals.push({
          type: 'network',
          strategy: signal.strategy,
          weight: signal.weight,
          detail: signal.description,
        });
        continue;
      }
      if (signal.bodyPattern && capture.bodySnippet && signal.bodyPattern.test(capture.bodySnippet)) {
        if (this._signals.some((s) => s.detail === signal.description)) continue;
        this._findings.push(`${signal.description} in ${this._shortUrl(capture.url)}`);
        this._signals.push({
          type: 'content',
          strategy: signal.strategy,
          weight: signal.weight,
          detail: signal.description,
        });
      }
    }

    // Track any XHR/fetch URL whose body contains a PDF field — used as a
    // fallback api_endpoint when the URL doesn't match a known provider pattern.
    if (
      ['xhr', 'fetch'].includes(capture.resourceType) &&
      capture.bodySnippet &&
      PDF_BODY_PATTERNS.some((p) => p.test(capture.bodySnippet))
    ) {
      if (!this._bodySignalUrls.includes(capture.url)) {
        this._bodySignalUrls.push(capture.url);
      }
    }
  }

  /**
   * Returns the URL of the first XHR/fetch response whose body contained a
   * recognised PDF field (pdfUrl, pdf_url, etc.), regardless of whether the URL
   * matched a known provider pattern. Used as a last-resort api_endpoint when
   * findApiEndpoint() returns nothing.
   */
  findApiEndpointFromBodySignals(): string | undefined {
    return this._bodySignalUrls[0];
  }

  /** Best API endpoint URL detected for a given strategy */
  findApiEndpoint(strategy: StrategyType): string | undefined {
    for (const provider of KNOWN_PROVIDERS) {
      if (provider.strategy !== strategy) continue;
      const match = this._captures.find((c) => {
        if (!provider.urlPattern.test(c.url)) return false;
        return provider.apiEndpointPattern ? provider.apiEndpointPattern.test(c.url) : true;
      });
      if (match) return match.url;
    }
    return undefined;
  }

  get capturedRequests(): readonly CapturedRequest[] {
    return this._captures;
  }

  private _shortUrl(url: string): string {
    try {
      const u = new URL(url);
      return u.hostname + u.pathname.slice(0, 60);
    } catch {
      return url.slice(0, 80);
    }
  }
}
