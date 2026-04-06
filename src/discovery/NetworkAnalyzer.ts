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

const MAX_BODY_BYTES = 2048;

const SKIP_RESOURCE_TYPES = new Set([
  'image', 'font', 'stylesheet', 'media', 'websocket', 'manifest',
]);

export class NetworkAnalyzer {
  private readonly _captures: CapturedRequest[] = [];
  private readonly _signals: DetectionSignal[] = [];
  private readonly _findings: string[] = [];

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

  /** Call after page interaction is complete. Safe to call multiple times. */
  analyse(): { signals: DetectionSignal[]; findings: string[] } {
    for (const capture of this._captures) {
      this._matchProviders(capture);
      this._matchResponseSignals(capture);
    }
    return { signals: [...this._signals], findings: [...this._findings] };
  }

  private _matchProviders(capture: CapturedRequest): void {
    for (const provider of KNOWN_PROVIDERS) {
      if (!provider.urlPattern.test(capture.url)) continue;
      if (provider.apiEndpointPattern && !provider.apiEndpointPattern.test(capture.url)) continue;

      const finding = `Known provider: ${provider.name} → ${this._shortUrl(capture.url)}`;
      if (this._findings.includes(finding)) continue;

      this._findings.push(finding);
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
        this._findings.push(`${signal.description} in ${this._shortUrl(capture.url)}`);
        this._signals.push({
          type: 'content',
          strategy: signal.strategy,
          weight: signal.weight,
          detail: signal.description,
        });
      }
    }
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
