import type { IQueue } from '../core/interfaces/IQueue';
import type { CrawlJob, Priority } from '../models/types';

export class InMemoryQueue implements IQueue {
  private readonly lanes = new Map<Priority, CrawlJob[]>([
    [1, []],
    [2, []],
    [3, []],
  ]);

  async enqueue(job: CrawlJob): Promise<void> {
    this.lanes.get(job.priority)!.push(job);
  }

  async dequeue(batchSize: number): Promise<CrawlJob[]> {
    for (const priority of [1, 2, 3] as Priority[]) {
      const lane = this.lanes.get(priority)!;
      if (lane.length > 0) {
        return lane.splice(0, batchSize);
      }
    }
    return [];
  }

  // Messages are removed on dequeue; nothing to acknowledge locally.
  async acknowledge(_jobId: string): Promise<void> {}

  // In local mode, failed jobs are dropped. SQS handles re-queuing in cloud.
  async nack(_jobId: string, _delaySeconds: number): Promise<void> {}

  size(): number {
    let total = 0;
    for (const lane of this.lanes.values()) total += lane.length;
    return total;
  }
}
