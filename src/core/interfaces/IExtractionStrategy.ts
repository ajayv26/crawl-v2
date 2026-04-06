import type {
  RetailerConfig,
  ExtractionResult,
  HealthStatus,
  WorkerType,
  CrawlContext,
  StrategyType,
} from '../../models/types';

export interface IExtractionStrategy {
  readonly type: StrategyType;
  extract(config: RetailerConfig, ctx: CrawlContext): Promise<ExtractionResult>;
  detectLayoutChange(config: RetailerConfig): Promise<HealthStatus>;
  outputType(config: RetailerConfig): 'pdf' | 'images' | 'both';
  estimatedWorkerType(): WorkerType;
}
