/**
 * Strategy Auto-Discovery — Internal Types
 *
 * NOTE: StrategyType is intentionally imported from the project's shared models
 * so discovery results stay compatible with RetailerConfig and StrategyRegistry.
 */

import type { StrategyType } from '../models/types';

export type { StrategyType };

// ─── Signal ─────────────────────────────────────────────────────────────────

export interface DetectionSignal {
  type: 'network' | 'dom' | 'provider' | 'content';
  strategy: StrategyType;
  /** Contribution weight: 0.0 – 1.0 */
  weight: number;
  detail: string;
}

// ─── Network ─────────────────────────────────────────────────────────────────

export interface CapturedRequest {
  url: string;
  method: string;
  resourceType: string;
  status: number;
  contentType: string;
  /** First 2 KB of response body (JSON/text only) */
  bodySnippet: string;
}

// ─── DOM ─────────────────────────────────────────────────────────────────────

export interface CandidateLink {
  selector: string;
  count: number;
  samples: string[];
}

export interface ImageGalleryFinding {
  selector: string;
  imageCount: number;
  hasLazyLoad: boolean;
}

export interface IframeFinding {
  src: string;
  knownProvider?: string;
}

export interface DomFindings {
  pageTitle: string;
  flyerLinks: CandidateLink[];
  pdfDirectLinks: CandidateLink[];
  imageGalleries: ImageGalleryFinding[];
  iframes: IframeFinding[];
  lazyLoadDetected: boolean;
  scrollDepthImages: number;
}

// ─── Scoring ─────────────────────────────────────────────────────────────────

export interface StrategyScore {
  strategy: StrategyType;
  /** 0 – 100 */
  confidence: number;
  signals: DetectionSignal[];
}

// ─── Validation ──────────────────────────────────────────────────────────────

export interface ValidatedSelector {
  name: string;
  selector: string;
  matchCount: number;
  passed: boolean;
  sample?: string;
}

// ─── Report ──────────────────────────────────────────────────────────────────

export interface DetectionReport {
  url: string;
  pageTitle: string;
  analyzedAt: string;
  totalRequests: number;
  networkFindings: string[];
  domFindings: DomFindings;
  strategyScores: StrategyScore[];
  recommended: StrategyType;
  confidence: number;
  validatedSelectors: ValidatedSelector[];
  detectedApiEndpoint?: string;
}

// ─── Generated Config (matches RetailerConfig YAML schema exactly) ────────────

export interface DiscoveryRegionEntry {
  catalog_url: string;
  magazine_host?: string;
  flyer_path_prefix?: string;
}

export interface DiscoveryExtractionConfig {
  api_endpoint?: string;
  magazine_host?: string;
  auth_type: 'none' | 'cookie' | 'oauth' | 'bearer';
  auth_config: Record<string, unknown>;
  output_type: 'pdf' | 'images' | 'both';
  selectors: Record<string, string>;
  selectors_version: string;
  selector_baseline_score: number;
  scroll_trigger?: boolean;
  scroll_wait_ms?: number;
  scroll_cycles?: number;
  scroll_steps?: number;
  wait_for_selector?: string;
  timeout_ms: number;
  navigation_strategy: 'domcontentloaded' | 'networkidle';
  rate_limit_ms: number;
  retry_attempts: number;
  retry_initial_delay_ms: number;
  max_file_size_mb: number;
  user_agent: 'rotating' | 'fixed' | 'custom';
  proxy_required: boolean;
  proxy_pool: 'residential' | 'datacenter' | 'none';
}

export interface GeneratedRetailerConfig {
  retailer_id: string;
  display_name: string;
  strategy: StrategyType;
  enabled: boolean;
  priority: 1 | 2 | 3;
  schedule: string;
  extraction: DiscoveryExtractionConfig;
  regions: Record<string, DiscoveryRegionEntry>;
}
