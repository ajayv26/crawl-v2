import { existsSync, mkdirSync } from 'fs';
import { readFile, writeFile, appendFile } from 'fs/promises';
import { join } from 'path';
import type { Flyer } from '../models/types';
import type { ILogger } from '../core/interfaces/ILogger';

const INDEX_FILE = 'flyers.json';
const CSV_FILE = 'flyers.csv';
const CSV_HEADER =
  'slug,retailer_id,region,title,url,pdf_url,start_date,end_date,sha256,discovered_at,downloaded_at,local_path\n';

function escapeCSV(value: string | undefined): string {
  if (!value) return '""';
  return `"${value.replace(/"/g, '""')}"`;
}

function flyerToCSVRow(f: Flyer): string {
  return [
    f.slug,
    f.retailer_id,
    f.region,
    f.title,
    f.url,
    f.pdf_url ?? '',
    f.start_date ?? '',
    f.end_date ?? '',
    f.sha256 ?? '',
    f.discovered_at,
    f.downloaded_at ?? '',
    f.local_path ?? '',
  ]
    .map(escapeCSV)
    .join(',') + '\n';
}

export class FlyerRepository {
  /** Key: "{retailer_id}:{slug}" — prevents cross-retailer slug collisions */
  private readonly slugIndex = new Map<string, Flyer>();

  private static key(retailerId: string, slug: string): string {
    return `${retailerId}:${slug}`;
  }
  private readonly indexPath: string;
  private readonly csvPath: string;

  constructor(
    private readonly outputDir: string,
    private readonly logger: ILogger,
  ) {
    mkdirSync(outputDir, { recursive: true });
    this.indexPath = join(outputDir, INDEX_FILE);
    this.csvPath = join(outputDir, CSV_FILE);
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.indexPath, 'utf-8');
      const records = JSON.parse(raw) as Flyer[];
      for (const flyer of records) {
        this.slugIndex.set(FlyerRepository.key(flyer.retailer_id, flyer.slug), flyer);
      }
      this.logger.info(
        `[FlyerRepository] Loaded ${this.slugIndex.size} existing records from index`,
      );
    } catch {
      // First run — no index yet
      this.logger.info('[FlyerRepository] No existing index found, starting fresh');
    }
  }

  existsBySlug(slug: string, retailerId: string): boolean {
    return this.slugIndex.has(FlyerRepository.key(retailerId, slug));
  }

  async save(flyer: Flyer): Promise<void> {
    this.slugIndex.set(FlyerRepository.key(flyer.retailer_id, flyer.slug), flyer);

    // Append one CSV row (fast, no full rewrite)
    const needsHeader = !existsSync(this.csvPath);
    await appendFile(this.csvPath, (needsHeader ? CSV_HEADER : '') + flyerToCSVRow(flyer));

    // Rewrite the full JSON index
    await writeFile(
      this.indexPath,
      JSON.stringify(Array.from(this.slugIndex.values()), null, 2),
      'utf-8',
    );
  }

  getAll(): Flyer[] {
    return Array.from(this.slugIndex.values());
  }

  size(): number {
    return this.slugIndex.size;
  }
}
