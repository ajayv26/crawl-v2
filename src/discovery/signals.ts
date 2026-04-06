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
  {
    name: 'Leaflets Schwarz (Lidl / Kaufland)',
    urlPattern: /leaflets\.schwarz|endpoints\.leaflets\.schwarz/i,
    strategy: 'pdf-api',
    confidence: 0.96,
    apiEndpointPattern: /\/v\d+\/flyer/i,
    notes: 'Returns pdfUrl directly in JSON response',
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
  {
    name: 'Publitas (services.publitas.com)',
    urlPattern: /services\.publitas\.com/i,
    strategy: 'publitas-api',
    confidence: 0.96,
    apiEndpointPattern: /\/publications/i,
    notes: 'Publitas REST2 wrapper — use publitas-api strategy',
  },
  {
    name: 'Publitas CDN (view.publitas.com)',
    urlPattern: /view\.publitas\.com/i,
    strategy: 'publitas-api',
    confidence: 0.90,
    notes: 'Publitas viewer — underlying API returns paginated image URLs',
  },

  // ── iPaper providers ─────────────────────────────────────────────────────
  {
    name: 'iPaper viewer',
    urlPattern: /ipaper\.io/i,
    strategy: 'image-api',
    confidence: 0.95,
    notes: 'iPaper catalog viewer — returns image URLs per page',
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
];

// ─── DOM Selector Candidates ──────────────────────────────────────────────────

/** Selectors that typically point to flyer/catalog listing pages */
export const FLYER_LINK_SELECTORS: string[] = [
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
  '[class*="flyer"] a',
  '[class*="catalog"] a',
  '[class*="brochure"] a',
];

export const PDF_DIRECT_SELECTORS: string[] = [
  'a[href$=".pdf"]',
  'a[href*=".pdf?"]',
  'a[download][href*="pdf"]',
  'a[href*="download"][href*="pdf"]',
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
