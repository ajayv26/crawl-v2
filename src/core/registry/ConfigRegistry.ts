import { readFileSync, readdirSync, existsSync } from 'fs';
import { join } from 'path';
import yaml from 'js-yaml';
import type { RetailerConfig, StrategyType, Priority } from '../../models/types';
import type { ILogger } from '../interfaces/ILogger';

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export interface ReloadResult {
  loaded: number;
  skipped: number;
  errors: string[];
}

const REQUIRED_FIELDS: ReadonlyArray<keyof RetailerConfig> = [
  'retailer_id',
  'display_name',
  'strategy',
  'enabled',
  'priority',
  'schedule',
  'regions',
  'extraction',
];

const VALID_STRATEGIES = new Set<string>([
  'pdf-api',
  'pdf-browser',
  'image-api',
  'image-browser',
  'pdf-print',
  'publitas-api',
  'hybrid',
]);

export class ConfigRegistry {
  private configs = new Map<string, RetailerConfig>();

  constructor(
    private readonly configDir: string,
    private readonly logger: ILogger,
  ) {}

  load(): ReloadResult {
    const result: ReloadResult = { loaded: 0, skipped: 0, errors: [] };

    if (!existsSync(this.configDir)) {
      result.errors.push(`Config directory not found: ${this.configDir}`);
      return result;
    }

    const files = readdirSync(this.configDir).filter(
      f => f.endsWith('.yaml') || f.endsWith('.yml'),
    );

    for (const file of files) {
      try {
        const raw = readFileSync(join(this.configDir, file), 'utf-8');
        const parsed = yaml.load(raw) as unknown;
        const validation = this.validate(parsed);

        if (!validation.valid) {
          this.logger.warn(
            `[ConfigRegistry] Skipping ${file}: ${validation.errors.join(', ')}`,
          );
          result.skipped++;
          result.errors.push(`${file}: ${validation.errors.join(', ')}`);
          continue;
        }

        const config = parsed as RetailerConfig;
        this.configs.set(config.retailer_id, config);
        result.loaded++;
        this.logger.debug(`[ConfigRegistry] Loaded ${config.retailer_id}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push(`${file}: ${msg}`);
        result.skipped++;
      }
    }

    this.logger.info(
      `[ConfigRegistry] ${result.loaded} configs loaded, ${result.skipped} skipped`,
    );
    return result;
  }

  reload(): ReloadResult {
    this.configs.clear();
    return this.load();
  }

  getAll(): RetailerConfig[] {
    return Array.from(this.configs.values());
  }

  get(retailerId: string): RetailerConfig {
    const config = this.configs.get(retailerId);
    if (!config) throw new Error(`Retailer config not found: ${retailerId}`);
    return config;
  }

  validate(config: unknown): ValidationResult {
    if (!config || typeof config !== 'object') {
      return { valid: false, errors: ['Config must be a non-null object'] };
    }
    const obj = config as Record<string, unknown>;
    const errors: string[] = [];

    for (const field of REQUIRED_FIELDS) {
      if (obj[field] === undefined || obj[field] === null) {
        errors.push(`Missing required field: ${field}`);
      }
    }

    if (obj.strategy && !VALID_STRATEGIES.has(obj.strategy as string)) {
      errors.push(`Unknown strategy: '${obj.strategy}'`);
    }

    if (obj.extraction && typeof obj.extraction === 'object') {
      const ext = obj.extraction as Record<string, unknown>;
      if (!ext.selectors) errors.push('extraction.selectors is required');
      if (!ext.selectors_version) errors.push('extraction.selectors_version is required');
    }

    if (obj.regions && typeof obj.regions === 'object' && !Array.isArray(obj.regions)) {
      const regions = obj.regions as Record<string, unknown>;
      if (Object.keys(regions).length === 0) {
        errors.push('regions must contain at least one region');
      }
      for (const [code, regionCfg] of Object.entries(regions)) {
        if (!regionCfg || typeof regionCfg !== 'object') {
          errors.push(`regions.${code} must be an object`);
          continue;
        }
        if (!(regionCfg as Record<string, unknown>).catalog_url) {
          errors.push(`regions.${code}.catalog_url is required`);
        }
      }
    } else if (obj.regions !== undefined && obj.regions !== null) {
      errors.push('regions must be an object mapping region codes to { catalog_url }');
    }

    return { valid: errors.length === 0, errors };
  }

  byStrategy(): Map<StrategyType, RetailerConfig[]> {
    const result = new Map<StrategyType, RetailerConfig[]>();
    for (const config of this.configs.values()) {
      const existing = result.get(config.strategy) ?? [];
      existing.push(config);
      result.set(config.strategy, existing);
    }
    return result;
  }

  byPriority(): Map<Priority, RetailerConfig[]> {
    const result = new Map<Priority, RetailerConfig[]>();
    for (const config of this.configs.values()) {
      const existing = result.get(config.priority) ?? [];
      existing.push(config);
      result.set(config.priority, existing);
    }
    return result;
  }
}
