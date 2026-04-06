import cron from 'node-cron';
import { randomUUID } from 'crypto';
import type { IScheduler } from '../core/interfaces/IScheduler';
import type { IQueue } from '../core/interfaces/IQueue';
import type { ILogger } from '../core/interfaces/ILogger';
import type { ConfigRegistry } from '../core/registry/ConfigRegistry';

export class LocalScheduler implements IScheduler {
  private readonly tasks: cron.ScheduledTask[] = [];

  constructor(
    private readonly registry: ConfigRegistry,
    private readonly queue: IQueue,
    private readonly logger: ILogger,
  ) {}

  start(): void {
    const configs = this.registry.getAll().filter(c => c.enabled);
    for (const config of configs) {
      if (!cron.validate(config.schedule)) {
        this.logger.warn(
          `[Scheduler] Invalid cron for ${config.retailer_id}: '${config.schedule}'`,
        );
        continue;
      }
      const task = cron.schedule(
        config.schedule,
        () => void this.triggerNow(config.retailer_id),
        { timezone: 'UTC' },
      );
      this.tasks.push(task);
      this.logger.info(
        `[Scheduler] Scheduled ${config.retailer_id} @ '${config.schedule}' UTC`,
      );
    }
    this.logger.info(`[Scheduler] ${this.tasks.length} retailers scheduled`);
  }

  stop(): void {
    for (const task of this.tasks) task.stop();
    this.tasks.length = 0;
    this.logger.info('[Scheduler] All schedules stopped');
  }

  async triggerNow(retailerId: string): Promise<void> {
    const config = this.registry.get(retailerId);
    await this.queue.enqueue({
      retailerId,
      priority: config.priority,
      triggeredAt: new Date().toISOString(),
      jobId: randomUUID(),
    });
    this.logger.info(`[Scheduler] Enqueued ${retailerId} (priority=${config.priority})`);
  }
}
