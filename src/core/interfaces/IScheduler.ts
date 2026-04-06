export interface IScheduler {
  start(): void;
  stop(): void;
  triggerNow(retailerId: string): Promise<void>;
}
