import type { IExtractionStrategy } from '../interfaces/IExtractionStrategy';
import type { StrategyType, RetailerConfig } from '../../models/types';

export class UnknownStrategyError extends Error {
  constructor(strategy: string, retailerId: string) {
    super(`Unknown strategy '${strategy}' for retailer '${retailerId}'`);
    this.name = 'UnknownStrategyError';
  }
}

export class StrategyRegistry {
  private readonly map = new Map<StrategyType, IExtractionStrategy>();

  register(strategy: IExtractionStrategy): this {
    this.map.set(strategy.type, strategy);
    return this;
  }

  get(config: RetailerConfig): IExtractionStrategy {
    const strategy = this.map.get(config.strategy);
    if (!strategy) {
      throw new UnknownStrategyError(config.strategy, config.retailer_id);
    }
    return strategy;
  }

  has(type: StrategyType): boolean {
    return this.map.has(type);
  }

  registeredTypes(): StrategyType[] {
    return Array.from(this.map.keys());
  }
}
