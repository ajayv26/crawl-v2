import type { Browser } from 'playwright';

export type StrategyType =
  | 'pdf-api'
  | 'pdf-browser'
  | 'image-api'
  | 'image-browser'
  | 'pdf-print'
  | 'publitas-api'
  | 'hybrid';

export type Priority = 1 | 2 | 3;
export type WorkerType = 'lambda' | 'ecs';
export type AuthType = 'none' | 'cookie' | 'oauth' | 'bearer';
export type OutputType = 'pdf' | 'images' | 'both';
export type NavigationStrategy = 'domcontentloaded' | 'networkidle';
export type UserAgentMode = 'rotating' | 'fixed' | 'custom';
export type ProxyPool = 'residential' | 'datacenter' | 'none';
export type HealthStatusLabel = 'healthy' | 'degraded' | 'degraded_critical' | 'broken';

export interface RetailerSelectors {
  readonly flyer_links: string;
  readonly title?: string;
  readonly date_start?: string;
  readonly date_end?: string;
  readonly pdf_direct?: string;
  readonly image_list?: string;
}

export interface RegionConfig {
  readonly catalog_url: string;
  readonly schedule?: string;
  /** iPaper viewer subdomain for this region (e.g. "folder.aldi.nl"). Overrides extraction.magazine_host. */
  readonly magazine_host?: string;
  /** Path prefix used to identify flyer links in __NEXT_DATA__ (e.g. "/folders/"). Derived from selector if omitted. */
  readonly flyer_path_prefix?: string;
}

export interface RetailerExtractionConfig {
  readonly api_endpoint?: string;
  readonly magazine_host?: string;
  readonly auth_type: AuthType;
  readonly auth_config?: Record<string, unknown>;
  readonly output_type: OutputType;
  readonly image_format?: 'jpeg' | 'webp' | 'png';
  readonly image_dpi?: number;
  readonly selectors: RetailerSelectors;
  readonly selectors_version: string;
  readonly selector_baseline_score?: number;
  readonly scroll_trigger?: boolean;
  readonly scroll_wait_ms?: number;
  readonly scroll_cycles?: number;
  readonly scroll_steps?: number;
  readonly wait_for_selector?: string;
  readonly timeout_ms?: number;
  readonly navigation_strategy?: NavigationStrategy;
  readonly rate_limit_ms?: number;
  readonly retry_attempts?: number;
  readonly retry_initial_delay_ms?: number;
  readonly max_file_size_mb?: number;
  readonly user_agent?: UserAgentMode;
  readonly proxy_required?: boolean;
  readonly proxy_pool?: ProxyPool;
}

export interface RetailerConfig {
  readonly retailer_id: string;
  readonly display_name: string;
  readonly strategy: StrategyType;
  readonly enabled: boolean;
  readonly priority: Priority;
  readonly schedule: string;
  readonly regions: Readonly<Record<string, RegionConfig>>;
  readonly extraction: RetailerExtractionConfig;
}

export interface Flyer {
  readonly retailer_id: string;
  readonly region: string;
  readonly slug: string;
  readonly title: string;
  readonly url: string;
  readonly pdf_url?: string;
  readonly image_urls?: string[];
  readonly start_date?: string;
  readonly end_date?: string;
  readonly discovered_at: string;
  readonly selectors_version: string;
  // populated after download
  sha256?: string;
  downloaded_at?: string;
  local_path?: string;
}

export interface CrawlJob {
  readonly retailerId: string;
  readonly priority: Priority;
  readonly triggeredAt: string;
  readonly jobId: string;
}

export interface RawAsset {
  readonly pdfUrl?: string;
  readonly imageUrls?: string[];
  readonly title?: string;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly slug: string;
  readonly sourceUrl: string;
  readonly region: string;
}

export interface ExtractionResult {
  readonly assets: RawAsset[];
  readonly retailerId: string;
}

export interface CrawlContext {
  readonly browser: Browser;
  readonly crawlId: string;
  readonly regionFilter?: string;
}

export interface HealthStatus {
  readonly retailer_id: string;
  readonly selectors_version: string;
  readonly score: number;
  readonly failed_selectors: string[];
  readonly status: HealthStatusLabel;
  readonly checked_at: string;
}

export interface FileMetadata {
  readonly contentType: string;
  readonly sha256: string;
  readonly sizeHint?: number;
}
