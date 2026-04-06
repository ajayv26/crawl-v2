import axios from 'axios';
import { createWriteStream, mkdirSync } from 'fs';
import { createHash } from 'crypto';
import { join, dirname } from 'path';
import type { ILogger } from '../core/interfaces/ILogger';

export interface DownloadResult {
  localPath: string;
  sha256: string;
  sizeBytes: number;
}

export class PdfDownloader {
  constructor(private readonly logger: ILogger) {}

  async download(
    pdfUrl: string,
    destPath: string,
    extraHeaders?: Record<string, string>,
  ): Promise<DownloadResult> {
    mkdirSync(dirname(destPath), { recursive: true });

    const response = await axios.get<NodeJS.ReadableStream>(pdfUrl, {
      responseType: 'stream',
      timeout: 120_000,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        ...extraHeaders,
      },
    });

    return new Promise<DownloadResult>((resolve, reject) => {
      const hash = createHash('sha256');
      let sizeBytes = 0;
      const writer = createWriteStream(destPath);

      response.data.on('data', (chunk: Buffer) => {
        hash.update(chunk);
        sizeBytes += chunk.length;
      });

      response.data.pipe(writer);

      writer.on('finish', () => {
        resolve({ localPath: destPath, sha256: hash.digest('hex'), sizeBytes });
      });

      writer.on('error', reject);
      response.data.on('error', reject);
    });
  }

  buildDestPath(outputDir: string, retailerId: string, region: string, slug: string): string {
    return join(outputDir, 'pdfs', retailerId, region, `${slug}.pdf`);
  }
}
