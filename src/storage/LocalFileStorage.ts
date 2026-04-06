import {
  createWriteStream,
  mkdirSync,
  existsSync,
  readdirSync,
  statSync,
} from 'fs';
import { readFile, writeFile } from 'fs/promises';
import { join, dirname } from 'path';
import type { Readable } from 'stream';
import type { IStorage } from '../core/interfaces/IStorage';
import type { FileMetadata } from '../models/types';

const HASH_INDEX_FILE = 'sha256-index.json';

export class LocalFileStorage implements IStorage {
  private readonly hashIndex = new Map<string, string>();

  constructor(private readonly outputDir: string) {
    mkdirSync(outputDir, { recursive: true });
    void this.loadHashIndex();
  }

  async write(key: string, stream: Readable, metadata: FileMetadata): Promise<string> {
    const filePath = join(this.outputDir, key);
    mkdirSync(dirname(filePath), { recursive: true });

    await new Promise<void>((resolve, reject) => {
      const writer = createWriteStream(filePath);
      stream.pipe(writer);
      writer.on('finish', resolve);
      writer.on('error', reject);
      stream.on('error', reject);
    });

    this.hashIndex.set(metadata.sha256, key);
    await this.persistHashIndex();
    return key;
  }

  async existsBySha256(hash: string): Promise<boolean> {
    return this.hashIndex.has(hash);
  }

  async presignedUrl(key: string, _expiresInSeconds: number): Promise<string> {
    return `file://${join(this.outputDir, key)}`;
  }

  async *list(prefix: string): AsyncIterableIterator<string> {
    const dir = join(this.outputDir, prefix);
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (!statSync(join(dir, name)).isDirectory()) {
        yield join(prefix, name);
      }
    }
  }

  private async loadHashIndex(): Promise<void> {
    try {
      const raw = await readFile(join(this.outputDir, HASH_INDEX_FILE), 'utf-8');
      const entries = JSON.parse(raw) as Record<string, string>;
      for (const [hash, key] of Object.entries(entries)) {
        this.hashIndex.set(hash, key);
      }
    } catch {
      // First run — index doesn't exist yet
    }
  }

  private async persistHashIndex(): Promise<void> {
    await writeFile(
      join(this.outputDir, HASH_INDEX_FILE),
      JSON.stringify(Object.fromEntries(this.hashIndex), null, 2),
      'utf-8',
    );
  }
}
