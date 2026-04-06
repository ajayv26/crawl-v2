import type { Readable } from 'stream';
import type { FileMetadata } from '../../models/types';

export interface IStorage {
  write(key: string, stream: Readable, metadata: FileMetadata): Promise<string>;
  existsBySha256(hash: string): Promise<boolean>;
  presignedUrl(key: string, expiresInSeconds: number): Promise<string>;
  list(prefix: string): AsyncIterableIterator<string>;
}
