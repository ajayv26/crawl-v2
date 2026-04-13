/**
 * Enhanced PDF Download Detection
 *
 * Detects various PDF download mechanisms that basic DOM scanning might miss:
 *  - Download buttons (button, input[type=button], anchor with download attr)
 *  - Buttons with accessibility labels indicating download
 *  - Onclick handlers that trigger downloads
 *  - Dynamic XHR/fetch PDF requests captured during navigation
 *  - Multi-language button text patterns (German, French, Dutch, Italian, Spanish, etc.)
 */

import type { Page } from 'playwright';
import type { DetectionSignal } from './discoveryTypes';

export interface DownloadButtonCandidate {
  selector: string;
  text: string;
  href?: string;
  hasOnclick: boolean;
  ariaLabel?: string;
  confidence: number; // 0.0 - 1.0
  reason: string;
}

export interface DynamicPdfDownload {
  url: string;
  method: 'fetch' | 'xhr';
  timestamp: number;
  confidence: number;
  reason: string;
}

/** Ordered list of selectors used to open menus/toolbars inside catalog viewers */
const MENU_TOGGLE_SELECTORS: readonly string[] = [
  'button[aria-label*="menu" i]',
  'button[aria-label*="options" i]',
  'button[aria-label*="settings" i]',
  'button[aria-label*="more" i]',
  'button[class*="hamburger"]',
  '[class*="hamburger"] button',
  'button[class*="menu-toggle"]',
  'button[class*="nav-toggle"]',
  '[class*="toolbar"] button[aria-label]',
  '[data-testid*="menu"]',
  'button[class*="more-options"]',
  'button[class*="settings"]',
];

export class DownloadDetector {
  /**
   * Scan for download buttons on an already-loaded page (no PDF-stream wait).
   * Intended for catalog viewer pages opened after the listing page.
   */
  async detectButtons(page: Page): Promise<DownloadButtonCandidate[]> {
    return this._detectDownloadButtons(page);
  }

  /**
   * Click common menu / hamburger / toolbar toggles, then scan for download
   * buttons that only appear after the menu is open.
   * Stops early once high-confidence buttons are found to minimise side-effects.
   */
  async analyzeMenuDownloads(page: Page): Promise<{
    buttons: DownloadButtonCandidate[];
    signals: DetectionSignal[];
  }> {
    const allButtons: DownloadButtonCandidate[] = [];

    for (const menuSel of MENU_TOGGLE_SELECTORS) {
      // Stop once we already have high-confidence results
      if (allButtons.some((b) => b.confidence >= 0.65)) break;

      try {
        const toggle = page.locator(menuSel).first();
        if ((await toggle.count()) === 0) continue;

        await toggle.click({ timeout: 2_000 });
        await page.waitForTimeout(800);

        const buttons = await this._detectDownloadButtons(page);
        for (const btn of buttons) {
          if (!allButtons.some((b) => b.selector === btn.selector && b.text === btn.text)) {
            allButtons.push(btn);
          }
        }

        // Close menu so the next toggle attempt starts clean
        await page.keyboard.press('Escape').catch(() => undefined);
        await page.waitForTimeout(400);
      } catch {
        // Menu click failed or timed out — try next selector
      }
    }

    const signals: DetectionSignal[] = [];
    if (allButtons.length > 0) {
      const highConf = allButtons.filter((b) => b.confidence >= 0.65);
      signals.push({
        type: 'dom',
        strategy: 'pdf-browser',
        weight: highConf.length > 0 ? 0.85 : 0.55,
        detail: `Catalog menu: ${allButtons.length} download button(s) revealed via menu interaction`,
      });
    }

    return { buttons: allButtons, signals };
  }

  /**
   * Detect download buttons on the already-loaded page.
   * Dynamic PDF stream responses are captured by NetworkAnalyzer (attached before
   * navigation) and matched via RESPONSE_SIGNALS — no need to duplicate that here.
   */
  async analyzeDownloads(page: Page): Promise<{
    buttons: DownloadButtonCandidate[];
    dynamicPdfs: DynamicPdfDownload[];
    signals: DetectionSignal[];
  }> {
    const [buttons] = await Promise.all([
      this._detectDownloadButtons(page),
    ]);
    const dynamicPdfs: DynamicPdfDownload[] = [];

    const signals: DetectionSignal[] = [];

    // ── Download button signals ──────────────────────────────────────────────
    if (buttons.length > 0) {
      const highConfidence = buttons.filter((b) => b.confidence >= 0.65); // Lowered threshold
      if (highConfidence.length > 0) {
        signals.push({
          type: 'dom',
          strategy: 'pdf-browser',
          weight: 0.85, // Increased from 0.80 — buttons are a strong signal
          detail: `Found ${highConfidence.length} high-confidence download button(s): ${highConfidence
            .map((b) => b.text || '(no text)'.slice(0, 15))
            .join(', ')}`,
        });
      } else if (buttons.length > 0) {
        // Even medium-confidence buttons suggest pdf-browser is possible
        signals.push({
          type: 'dom',
          strategy: 'pdf-browser',
          weight: 0.55,
          detail: `Found ${buttons.length} download button candidate(s) (medium confidence)`,
        });
      }
    }

    // ── Dynamic PDF request signals ──────────────────────────────────────────
    if (dynamicPdfs.length > 0) {
      signals.push({
        type: 'network',
        strategy: 'pdf-api',
        weight: 0.80,
        detail: `Dynamic PDF requests detected (${dynamicPdfs.length}): ${dynamicPdfs
          .slice(0, 2)
          .map((d) => new URL(d.url).pathname)
          .join(', ')}…`,
      });
    }

    return { buttons, dynamicPdfs, signals };
  }

  /**
   * Detect download buttons: <button>, <input type=button>, <a download>, etc.
   * Also detects buttons with download-related classes or aria labels
   */
  private async _detectDownloadButtons(page: Page): Promise<DownloadButtonCandidate[]> {
    try {
      const candidates = await page.evaluate(() => {
        const results: DownloadButtonCandidate[] = [];
        const downloadKeywords = [
          'download',
          'herunterladen',
          'télécharger',
          'descargar',
          'scaricare',
          'downloaderen',
          'hämta',
          'laste ned',
          'hent',
          'ladda ner',
          'pdf',
          'export',
          'save',
          'speichern',
          'enregistrer',
          'guardar',
          'bajado',
          'baixar',
        ];

        const downloadClassPatterns = [
          /download/i,
          /pdf/i,
          /export/i,
          /save/i,
          /flyer/i,
          /prospekt/i,
          /brochure/i,
          /catalog/i,
          /leaflet/i,
        ];

        // ── Consent / cookie dialog exclusion patterns ────────────────────────
        // GDPR consent banners on German/EU sites contain buttons with text like
        // "Zustimmen", "Ablehnen", "Allen zustimmen", "schließen" and submit
        // buttons inside consent forms. These must be excluded before any matching.
        const consentContainerSelectors = [
          '[id*="consent" i]', '[id*="cookie" i]', '[id*="gdpr" i]', '[id*="cmp" i]',
          '[class*="consent" i]', '[class*="cookie" i]', '[class*="gdpr" i]',
          '[class*="privacy" i]', '[class*="CookieBanner" i]', '[data-nosnippet]',
        ];
        const consentRoots = new Set<Element>();
        consentContainerSelectors.forEach((sel) => {
          document.querySelectorAll(sel).forEach((el) => consentRoots.add(el));
        });
        const isInsideConsentDialog = (el: Element): boolean => {
          let node: Element | null = el;
          while (node) {
            if (consentRoots.has(node)) return true;
            node = node.parentElement;
          }
          return false;
        };

        // ── Consent-specific text that should never trigger download detection ──
        const consentKeywords = [
          'zustimmen', 'ablehnen', 'schließen', 'akzeptieren', 'einwilligung',
          'datenschutz', 'impressum', 'cookie', 'consent', 'privacy', 'accepter',
          'accepteren', 'weigeren', 'aceptar', 'rechazar', 'accetta', 'rifiuta',
          'allen zustimmen', 'auswahl erlauben', 'anpassen',
        ];

        // ── Scan button elements ──────────────────────────────────────────────
        document.querySelectorAll('button, a[href*="pdf"], a[download]').forEach((elem) => {
          // Skip anything inside a consent/cookie/GDPR dialog
          if (isInsideConsentDialog(elem)) return;

          const text = (elem.textContent || '').trim().toLowerCase();

          // Skip if the visible text is a known consent action (exact, prefix, or substring match)
          if (consentKeywords.some((kw) => text === kw || text.startsWith(kw) || text.includes(kw))) return;

          const ariaLabel = elem.getAttribute('aria-label')?.toLowerCase() || '';
          const href = (elem as HTMLAnchorElement).href || '';
          const hasOnclick = !!elem.getAttribute('onclick');
          const dataAction = elem.getAttribute('data-action')?.toLowerCase() || '';
          const title = elem.getAttribute('title')?.toLowerCase() || '';
          const classList = Array.from(elem.classList).join(' ').toLowerCase();

          // Check parent element classes too (for buttons inside styled containers)
          const parentList = elem.parentElement
            ? Array.from(elem.parentElement.classList).join(' ').toLowerCase()
            : '';
          const grandparentList = elem.parentElement?.parentElement
            ? Array.from(elem.parentElement.parentElement.classList).join(' ').toLowerCase()
            : '';

          // Combine all text sources
          const allTextSources = [text, ariaLabel, dataAction, title, classList, parentList, grandparentList];

          // Check if element matches download patterns
          const matchesKeyword = downloadKeywords.some((kw) =>
            allTextSources.some((src) => src.includes(kw))
          );

          const matchesClassPattern = downloadClassPatterns.some((pattern) =>
            [classList, parentList, grandparentList].some((src) => pattern.test(src))
          );

          // Require .pdf file extension — bare /pdf paths match catalog listing pages
          // like "/catalog-as-pdf-viewer/" or "/pdf-downloads/" which are NOT downloads.
          const isPdfHref = /\.pdf(\?|#|$)/.test(href);
          const isDownloadAttr = (elem as HTMLAnchorElement).getAttribute('download') !== null;

          // Submit buttons are only considered if they also have another strong signal
          // (href to PDF, download attribute, or explicit download class/keyword).
          // Plain submit buttons inside forms are not download buttons.
          const isSubmitButton = (elem as HTMLButtonElement).type === 'submit'
            && (isPdfHref || isDownloadAttr || matchesClassPattern);

          if (matchesKeyword || matchesClassPattern || isPdfHref || isDownloadAttr || isSubmitButton) {
            // Generate unique selector using classes for better specificity
            let selector: string;
            const id = elem.id;
            
            if (id) {
              selector = `${elem.tagName.toLowerCase()}#${id}`;
            } else if (classList.includes('download') || classList.includes('pdf')) {
              // Use the most specific download-related class
              const relevantClasses = Array.from(elem.classList)
                .filter((c) => /download|pdf|export|flyer|prospekt/i.test(c))
                .join('.');
              if (relevantClasses) {
                selector = `${elem.tagName.toLowerCase()}.${relevantClasses}`;
              } else {
                selector = `${elem.tagName.toLowerCase()}[type="submit"]`;
              }
            } else if (parentList.includes('download') || parentList.includes('pdf')) {
              // Parent has download classes
              const relevantParentClasses = Array.from(elem.parentElement!.classList)
                .filter((c) => /download|pdf|export|flyer|prospekt/i.test(c))
                .slice(0, 2)
                .join('.');
              selector = `div.${relevantParentClasses} > button`;
            } else {
              selector = elem.tagName.toLowerCase();
            }

            // Calculate confidence
            let confidence = 0.5;
            if (isPdfHref) confidence += 0.3;
            if (isDownloadAttr) confidence += 0.2;
            if (matchesKeyword) confidence += 0.2;
            if (matchesClassPattern) confidence += 0.35;
            if (isSubmitButton) confidence += 0.10; // only reached when also has PDF/download/class signal
            if (hasOnclick) confidence += 0.1;
            confidence = Math.min(0.98, confidence);

            const reasons: string[] = [];
            if (matchesClassPattern) reasons.push(`Class matches download pattern (${classList.split(' ').find((c) => /download|pdf/i.test(c)) || 'download'})`);
            if (isPdfHref) reasons.push('Has .pdf in href');
            if (isDownloadAttr) reasons.push('Has download attribute');
            if (matchesKeyword) reasons.push(`Text/label/aria contains download keyword`);
            if (isSubmitButton) reasons.push('Is submit button');
            if (hasOnclick) reasons.push('Has onclick handler');

            results.push({
              selector,
              text: (elem.textContent || ariaLabel || title || 'Download').trim().slice(0, 50),
              href: href.slice(0, 100),
              hasOnclick,
              ariaLabel: ariaLabel || undefined,
              confidence,
              reason: reasons.join('; '),
            });
          }
        });

        return results;
      });

      return candidates;
    } catch (err) {
      return [];
    }
  }

}
