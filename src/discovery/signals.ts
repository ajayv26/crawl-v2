/**
 * Strategy Auto-Discovery — Signal Library
 *
 * This is the only file you need to edit when adding new retailers/providers.
 * All other discovery modules read from this file — no other changes needed.
 */

import type { StrategyType } from '../models/types';

// ─── Known API Providers ──────────────────────────────────────────────────────

export interface KnownProvider {
  name: string;
  /** Matched against the full request URL */
  urlPattern: RegExp;
  strategy: StrategyType;
  /** Base confidence when this provider is matched (0.0 – 1.0) */
  confidence: number;
  /** Optional: narrow match to a specific endpoint path */
  apiEndpointPattern?: RegExp;
  notes: string;
}

export const KNOWN_PROVIDERS: KnownProvider[] = [
  // ── PDF-API providers ────────────────────────────────────────────────────

  // Schwarz Group (Lidl): API returns pdfUrl per flyer slug
  {
    name: 'Leaflets Schwarz (Lidl)',
    urlPattern: /leaflets\.schwarz|endpoints\.leaflets\.schwarz/i,
    strategy: 'pdf-api',
    confidence: 0.96,
    apiEndpointPattern: /\/v\d+\/flyer/i,
    notes: 'Lidl catalog viewer + API — slug extracted from /ar/ URL segment',
  },
  // Schwarz Group (Kaufland): viewer on leaflets.kaufland.com, same API backend
  {
    name: 'Leaflets Kaufland',
    urlPattern: /leaflets\.kaufland\.com/i,
    strategy: 'pdf-api',
    confidence: 0.96,
    notes: 'Kaufland catalog viewer — same endpoints.leaflets.schwarz API as Lidl',
  },
  {
    name: 'Bonial / Kaufda / ProspektGuru',
    urlPattern: /bonial\.|kaufda\.|marktguru\.|prospektguru\./i,
    strategy: 'pdf-api',
    confidence: 0.88,
    notes: 'Bonial ecosystem — JSON API with pdfUrl field',
  },
  {
    name: 'Folder.nl',
    urlPattern: /folder\.nl/i,
    strategy: 'pdf-api',
    confidence: 0.88,
    notes: 'Dutch flyer aggregator — returns PDF URLs via API',
  },

  // ── Publitas-API providers ────────────────────────────────────────────────

  // Direct REST2 wrapper (e.g. Delsol): services.publitas.com/{group}/{wrapper}/publications
  // Response fields: pdf_download_url, cover_url, slug, title, online_at, schedule_offline_at
  {
    name: 'Publitas REST API (services.publitas.com)',
    urlPattern: /services\.publitas\.com/i,
    strategy: 'publitas-api',
    confidence: 0.96,
    apiEndpointPattern: /\/publications/i,
    notes: 'Publitas REST2 wrapper — account ID in URL path before /publications',
  },
  // Embedded viewer (e.g. REWE): view.publitas.com/{account_id}/{pub_id}/
  // Download button: a#downloadAsPdf with href pointing to view.publitas.com/pdfs/
  // Account ID is the first numeric path segment: view.publitas.com/89773/...
  {
    name: 'Publitas embedded viewer (view.publitas.com)',
    urlPattern: /view\.publitas\.com/i,
    strategy: 'publitas-api',
    confidence: 0.90,
    notes: 'Embedded Publitas viewer — extract account ID from view.publitas.com/{id}/ path',
  },

  // ── iPaper providers ─────────────────────────────────────────────────────

  // iPaper hosted viewer (generic ipaper.io domain)
  {
    name: 'iPaper viewer (ipaper.io)',
    urlPattern: /ipaper\.io/i,
    strategy: 'image-api',
    confidence: 0.95,
    notes: 'iPaper catalog viewer — returns image URLs per page',
  },
  // iPaper image CDN — appears for retailers hosting iPaper on own domains
  // (e.g. ALDI Nord: magazine.aldi-nord.de, Continente: folhetos.continente.pt)
  // If only images from CDN → image-api; if PDF download button present → pdf-browser
  {
    name: 'iPaper CDN (b-cdn.ipaper.io)',
    urlPattern: /b-cdn\.ipaper\.io/i,
    strategy: 'image-api',
    confidence: 0.88,
    notes: 'iPaper CDN for page images — check DOM for #modDownloadPdfBtn to upgrade to pdf-browser',
  },
  // iPaper CMS image endpoint — used by ALDI Nord (magazine.aldi-nord.de)
  // Pattern: ipapercms.dk/{account}/{category}/{year}/{publication}/Image.ashx?PageNumber={n}
  {
    name: 'iPaper CMS image API (ipapercms.dk)',
    urlPattern: /ipapercms\.dk/i,
    strategy: 'image-api',
    confidence: 0.92,
    notes: 'iPaper CMS page images — retailer uses own magazine domain over iPaper backend',
  },

  // ── PDF-browser providers ─────────────────────────────────────────────────
  {
    name: 'Issuu',
    urlPattern: /issuu\.com/i,
    strategy: 'pdf-browser',
    confidence: 0.82,
    notes: 'JS-rendered flipbook — Playwright intercepts PDF download',
  },
  {
    name: 'Flipsnack',
    urlPattern: /flipsnack\.com/i,
    strategy: 'pdf-browser',
    confidence: 0.85,
    notes: 'JS flipbook — Playwright intercepts download',
  },
  // Tjek (formerly Tjek.it) — catalog IDs embedded in image CDN URL paths.
  // The listing page loads catalog cover images from image-transformer-api.tjek.com;
  // catalog IDs sit in those paths: uploads/{CATALOG_ID}/p-1.webp
  // Extraction: intercept_request_pattern captures IDs → squid-api constructs PDF URL.
  {
    name: 'Tjek squid-api (download endpoint)',
    urlPattern: /squid-api\.tjek\.com/i,
    strategy: 'pdf-browser',
    confidence: 0.92,
    apiEndpointPattern: /\/v\d+\/catalogs/i,
    notes: 'Tjek download API — use intercept_request_pattern + intercept_pdf_url_template',
  },
  {
    name: 'Tjek image-transformer CDN (listing covers)',
    urlPattern: /image-transformer-api\.tjek\.com/i,
    strategy: 'pdf-browser',
    confidence: 0.86,
    notes: 'Tjek CDN — catalog IDs in image paths (uploads/{ID}/p-*.webp)',
  },

  // ── Image-browser providers ───────────────────────────────────────────────
  {
    name: 'Yumpu',
    urlPattern: /yumpu\.com/i,
    strategy: 'image-browser',
    confidence: 0.82,
    notes: 'Image-based viewer with lazy loading — scroll + extract src',
  },
  {
    name: 'Calameo',
    urlPattern: /calameo\.com|calaméo\.com/i,
    strategy: 'image-browser',
    confidence: 0.80,
    notes: 'Image-based viewer',
  },
];

// ─── DOM Fingerprints — Platform-specific elements found on catalog viewer pages ──
//
// These are checked on the catalog viewer page (Step 4c in StrategyDetector),
// NOT on the listing page. Each fingerprint provides high-confidence platform ID
// and, where applicable, a regex to extract a config value (e.g. account ID).
//
// Adding a new retailer: if you find a platform-specific DOM element manually,
// add it here — DomAnalyzer will scan for it automatically on catalog pages.

export interface DomFingerprint {
  name: string;
  /** CSS selector to test for presence on the catalog viewer page */
  selector: string;
  strategy: StrategyType;
  confidence: number;
  /**
   * If the element has an attribute (e.g. href) containing a config value,
   * specify the attribute name and a regex with one capture group.
   * The captured value is included in the signal detail for YamlGenerator to use.
   */
  extractFrom?: {
    attribute: string;
    pattern: RegExp;
    label: string;
  };
  notes: string;
}

export const KNOWN_DOM_FINGERPRINTS: DomFingerprint[] = [
  // ── Publitas embedded viewer ──────────────────────────────────────────────
  // REWE example: <a id="downloadAsPdf" href="https://view.publitas.com/89773/…/pdfs/…">
  // Account ID is the first numeric segment after view.publitas.com/
  {
    name: 'Publitas download button (#downloadAsPdf)',
    selector: 'a#downloadAsPdf[href*="view.publitas.com"]',
    strategy: 'publitas-api',
    confidence: 0.97,
    extractFrom: {
      attribute: 'href',
      pattern: /view\.publitas\.com\/(\d+)\//,
      label: 'publitas_account_id',
    },
    notes: 'Injected by Publitas into embedded viewers — href contains account ID',
  },
  // Publitas iframe embed (some retailers embed the viewer as an iframe)
  {
    name: 'Publitas viewer iframe',
    selector: 'iframe[src*="view.publitas.com"]',
    strategy: 'publitas-api',
    confidence: 0.93,
    extractFrom: {
      attribute: 'src',
      pattern: /view\.publitas\.com\/(\d+)\//,
      label: 'publitas_account_id',
    },
    notes: 'Publitas viewer embedded as iframe — account ID in src',
  },

  // ── iPaper PDF-download viewers ───────────────────────────────────────────
  // Continente: <button id="modDownloadPdfBtn">  — single catalog view
  // Pacifika:   <button id="modDownloadPdfListBtn"> — list/collection view
  // Both intercept a click that triggers a signed CloudFront PDF URL from b-cdn.ipaper.io
  {
    name: 'iPaper PDF download button (single)',
    selector: '#modDownloadPdfBtn, [id*="DownloadPdf"]',
    strategy: 'pdf-browser',
    confidence: 0.95,
    notes: 'iPaper single-publication download — Playwright intercepts signed PDF URL',
  },
  {
    name: 'iPaper PDF download button (list)',
    selector: '#modDownloadPdfListBtn',
    strategy: 'pdf-browser',
    confidence: 0.95,
    notes: 'iPaper list-view download — Playwright intercepts signed PDF URL',
  },

  // ── Schwarz Leaflets viewer ───────────────────────────────────────────────
  // Catalog links on Kaufland listing page point to leaflets.kaufland.com
  // The slug sits between the locale and /ar/: /{locale}/{slug}/ar/{store-id}
  {
    name: 'Kaufland Leaflets viewer link',
    selector: 'a[href*="leaflets.kaufland.com"]',
    strategy: 'pdf-api',
    confidence: 0.96,
    extractFrom: {
      attribute: 'href',
      pattern: /leaflets\.kaufland\.com\/[^/]+\/([^/]+)\/ar\//,
      label: 'flyer_slug',
    },
    notes: 'Links to Kaufland viewer — slug extracted from URL for Leaflets API call',
  },
  {
    name: 'Schwarz Leaflets viewer link',
    selector: 'a[href*="leaflets.schwarz"]',
    strategy: 'pdf-api',
    confidence: 0.96,
    extractFrom: {
      attribute: 'href',
      pattern: /leaflets\.schwarz\/[^/]+\/([^/]+)\/ar\//,
      label: 'flyer_slug',
    },
    notes: 'Links to Lidl/Schwarz viewer — slug extracted from URL',
  },

  // ── Tjek — catalog cover images on listing pages ──────────────────────────
  // Tjek-powered sites (Netto, etc.) load catalog covers from the Tjek image
  // CDN on the listing page. Catalog IDs are embedded in the image src path:
  //   uploads/{CATALOG_ID}/p-1.webp
  // Detecting these images on the listing page gives an early, high-confidence
  // Tjek signal without needing to open a catalog viewer page.
  {
    name: 'Tjek catalog cover images (listing page)',
    selector: 'img[src*="image-transformer-api.tjek.com"], [data-src*="image-transformer-api.tjek.com"], img[src*="squid-imageservice.tjek.com"]',
    strategy: 'pdf-browser',
    confidence: 0.88,
    notes: 'Tjek CDN images on listing page — use intercept_request_pattern to extract catalog IDs',
  },
];

// ─── Response Body / Content-Type Signals ────────────────────────────────────

export interface ResponseSignal {
  description: string;
  /** Matched against first 2 KB of response body */
  bodyPattern?: RegExp;
  /** Matched against Content-Type header */
  contentType?: string;
  strategy: StrategyType;
  weight: number;
}

export const RESPONSE_SIGNALS: ResponseSignal[] = [
  {
    description: 'JSON contains pdfUrl field',
    bodyPattern: /"pdfUrl"\s*:/i,
    strategy: 'pdf-api',
    weight: 0.90,
  },
  {
    description: 'JSON contains pdf_url field',
    bodyPattern: /"pdf_url"\s*:/i,
    strategy: 'pdf-api',
    weight: 0.90,
  },
  {
    description: 'JSON contains downloadUrl pointing to PDF',
    bodyPattern: /"downloadUrl"\s*:\s*"[^"]+\.pdf/i,
    strategy: 'pdf-api',
    weight: 0.88,
  },
  {
    description: 'JSON contains Publitas publications array',
    bodyPattern: /"publications"\s*:\s*\[/i,
    strategy: 'publitas-api',
    weight: 0.85,
  },
  {
    description: 'JSON contains pages array (image-per-page pattern)',
    bodyPattern: /"pages"\s*:\s*\[/i,
    strategy: 'image-api',
    weight: 0.72,
  },
  {
    description: 'JSON contains imageUrls array',
    bodyPattern: /"imageUrl[s]?"\s*:/i,
    strategy: 'image-api',
    weight: 0.80,
  },
  {
    description: 'Direct PDF binary response',
    contentType: 'application/pdf',
    strategy: 'pdf-browser',
    weight: 0.85,
  },
  {
    description: 'JSON contains flyer slug field',
    bodyPattern: /"slug"\s*:\s*"/i,
    strategy: 'pdf-api',
    weight: 0.35,
  },
  {
    description: 'JSON contains Tjek catalog array',
    bodyPattern: /"catalogs"\s*:\s*\[|"catalog_id"\s*:/i,
    strategy: 'pdf-browser',
    weight: 0.84,
  },
];

// ─── Shared Consent-Dismiss Selectors ────────────────────────────────────────
//
// Exported so ScrollingNavigator, PdfBrowserStrategy, and StrategyDetector all
// use exactly the same list. Edit here once — no other file needs updating.

export const CONSENT_ACCEPT_SELECTORS: readonly string[] = [
  // Usercentrics (Lidl, REWE, ALDI, dm, many German retailers)
  '[data-testid="uc-accept-all-button"]',
  // OneTrust (global)
  '#onetrust-accept-btn-handler',
  '#accept-recommended-btn-handler',
  // Cookiebot
  '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
  // Consentmanager (POCO, many German retailers)
  '#cmpbntyestxt',
  '.cmpboxbtnyes',
  '[id*="cmpbntyes"]',
  // German text patterns — most EU retailers in this system are German
  'button:has-text("Allen zustimmen")',
  'button:has-text("Alle akzeptieren")',
  'button:has-text("Alle zustimmen")',
  'button:has-text("Akzeptieren")',
  'button:has-text("Zustimmen")',
  // French
  'button:has-text("Tout accepter")',
  'button:has-text("Accepter tout")',
  // English fallback
  'button:has-text("Accept all")',
  'button:has-text("Accept All")',
  'button:has-text("Allow all cookies")',
  'button:has-text("Allow all")',
  // Generic data-attribute patterns
  '[data-testid*="accept-all" i]',
  '[data-cy*="accept" i]',
  '[id*="accept-all" i]',
  '[class*="accept-all" i]',
];

// ─── DOM Selector Candidates ──────────────────────────────────────────────────

/** Selectors that typically point to flyer/catalog listing pages */
export const FLYER_LINK_SELECTORS: string[] = [
  // ── URL-path keywords (most reliable — work across any framework) ───────────
  'a[href*="/l/"]',
  'a[href*="/prospekt"]',
  'a[href*="/prospekte"]',
  'a[href*="/catalog"]',
  'a[href*="/catalogue"]',
  'a[href*="/catalogues"]',
  'a[href*="/flyer"]',
  'a[href*="/flyers"]',
  'a[href*="/folder"]',
  'a[href*="/folders"]',
  'a[href*="/brochure"]',
  'a[href*="/brochures"]',
  'a[href*="/folheto"]',
  'a[href*="/volantino"]',
  'a[href*="/weekly-ad"]',
  'a[href*="/circular"]',
  'a[href*="/angebote"]',
  'a[href*="/offre"]',
  'a[href*="/offer"]',
  'a[href*="/leaflet"]',
  'a[href*="/leaflets"]',
  'a[href*="/tilbud"]',
  'a[href*="/tilbudsavis"]',
  'a[href*="/kampanj"]',
  'a[href*="/aktie"]',
  'a[href*="/aktion"]',
  'a[href*="/gazetka"]',
  'a[href*="/letaki"]',
  'a[href*="/letaky"]',
  'a[href*="/akcni"]',
  'a[href*="/publication"]',
  'a[href*="/publications"]',
  // ── data-testid attributes (React / Next.js design systems) ─────────────────
  'a[data-testid*="flyer" i]',
  'a[data-testid*="catalog" i]',
  'a[data-testid*="leaflet" i]',
  'a[data-testid*="brochure" i]',
  'a[data-testid*="publication" i]',
  'a[data-testid*="prospekt" i]',
  'a[data-testid*="folder" i]',
  // ── data-type / role attributes ───────────────────────────────────────────────
  '[data-type="publication"] a',
  '[data-type="leaflet"] a',
  '[data-type="catalog"] a',
  // ── class-based (CSS modules produce hashed classes; these match stable parts) ─
  '[class*="flyer"] a',
  '[class*="catalog"] a',
  '[class*="brochure"] a',
  '[class*="leaflet"] a',
  '[class*="publication"] a',
  '[class*="leaflet-item"] a',
  '[class*="catalog-item"] a',
  '[class*="flyer-item"] a',
  '[class*="ProspektTile"] a',
  '[class*="FlyerCard"] a',
  '[class*="CatalogCard"] a',
];

export const PDF_DIRECT_SELECTORS: string[] = [
  'a[href$=".pdf"]',
  'a[href*=".pdf?"]',
  'a[download][href*="pdf"]',
  'a[href*="download"][href*="pdf"]',
  'a[href*="getpdf"]',
  'a[href*="get-pdf"]',
  'a[href*="download-pdf"]',
  'a[href*="/pdf/"]',
  '[data-pdf-url]',
  'a[href*="pdfdownload"]',
];

export const IMAGE_GALLERY_SELECTORS: string[] = [
  '.catalog-page img',
  '.flyer-page img',
  '.page-image img',
  '[class*="catalog"] img',
  '[class*="flyer"] img',
  '[class*="brochure"] img',
  '[class*="page-"] img',
  '.swiper-slide img',
  '.owl-item img',
  '.slick-slide img',
];

/** Selector candidates for the `title` field */
export const TITLE_SELECTORS: string[] = [
  'h1.flyer-title',
  'h1.catalog-title',
  'h1[class*="title"]',
  '[class*="flyer"] h1',
  '[class*="catalog"] h1',
  '.publication-title',
  'h1',
];

/** Selector candidates for date fields */
export const DATE_SELECTORS: Record<string, string[]> = {
  date_start: [
    '[data-start-date]',
    '[data-valid-from]',
    '[data-date-from]',
    '[class*="start-date"]',
    '[class*="valid-from"]',
    'time[datetime]',
  ],
  date_end: [
    '[data-end-date]',
    '[data-valid-to]',
    '[data-date-to]',
    '[class*="end-date"]',
    '[class*="valid-to"]',
  ],
};
