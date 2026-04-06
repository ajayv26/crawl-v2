import type { CrawlJob } from '../../models/types';

export interface IQueue {
  enqueue(job: CrawlJob): Promise<void>;
  dequeue(batchSize: number): Promise<CrawlJob[]>;
  acknowledge(jobId: string): Promise<void>;
  nack(jobId: string, delaySeconds: number): Promise<void>;
  size(): number;
}
