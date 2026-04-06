import { join } from 'path';
import { BrowserManager } from '../primitives/BrowserManager';
import { RetryEngine } from '../primitives/RetryEngine';
import { PdfApiStrategy } from '../strategies/pdf-api/PdfApiStrategy';
import { IpaperStrategy } from '../strategies/ipaper/IpaperStrategy';
import { PdfBrowserStrategy } from '../strategies/pdf-browser/PdfBrowserStrategy';
import { PublitasApiStrategy } from '../strategies/publitas-api/PublitasApiStrategy';
import { StrategyRegistry } from '../core/registry/StrategyRegistry';
import { ConfigRegistry } from '../core/registry/ConfigRegistry';
import { InMemoryQueue } from '../queue/InMemoryQueue';
import { LocalFileStorage } from '../storage/LocalFileStorage';
import { LocalScheduler } from '../scheduler/LocalScheduler';
import type { ILogger } from '../core/interfaces/ILogger';

export interface AppContext {
  readonly configRegistry: ConfigRegistry;
  readonly strategyRegistry: StrategyRegistry;
  readonly queue: InMemoryQueue;
  readonly storage: LocalFileStorage;
  readonly scheduler: LocalScheduler;
  readonly browserManager: BrowserManager;
}

export function bootstrap(logger: ILogger): AppContext {
  // __dirname = src/app  →  ../.. = project root
  const crawlerRoot = join(__dirname, '..', '..');
  const configDir = join(crawlerRoot, 'retailers');
  const outputDir = join(crawlerRoot, 'output');

  const configRegistry = new ConfigRegistry(configDir, logger);
  const loadResult = configRegistry.load();
  if (loadResult.errors.length > 0) {
    logger.warn('[Bootstrap] Config load errors', { errors: loadResult.errors });
  }

  const retryEngine = new RetryEngine(logger);
  const browserManager = new BrowserManager(logger);

  const strategyRegistry = new StrategyRegistry()
    .register(new PdfApiStrategy(retryEngine, logger))
    .register(new IpaperStrategy(retryEngine, logger))
    .register(new PdfBrowserStrategy(retryEngine, logger))
    .register(new PublitasApiStrategy(retryEngine, logger));

  const queue = new InMemoryQueue();
  const storage = new LocalFileStorage(outputDir);
  const scheduler = new LocalScheduler(configRegistry, queue, logger);

  return { configRegistry, strategyRegistry, queue, storage, scheduler, browserManager };
}
