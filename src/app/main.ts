import { randomUUID } from 'crypto';
import { join } from 'path';
import { bootstrap } from './bootstrap';
import { Normalizer } from '../processing/Normalizer';
import { PdfDownloader } from '../processing/PdfDownloader';
import { FlyerRepository } from '../storage/FlyerRepository';
import type { ILogger } from '../core/interfaces/ILogger';

const logger: ILogger = {
  info: (msg, meta) =>
    console.log(`[INFO]  ${msg}${meta ? ' ' + JSON.stringify(meta) : ''}`),
  warn: (msg, meta) =>
    console.warn(`[WARN]  ${msg}${meta ? ' ' + JSON.stringify(meta) : ''}`),
  error: (msg, meta) =>
    console.error(`[ERROR] ${msg}${meta ? ' ' + JSON.stringify(meta) : ''}`),
  debug: (msg, meta) => {
    if (process.env.DEBUG) {
      console.debug(`[DEBUG] ${msg}${meta ? ' ' + JSON.stringify(meta) : ''}`);
    }
  },
};

async function main(): Promise<void> {
  const [, , command, ...args] = process.argv;
  const ctx = bootstrap(logger);

  switch (command) {
    case 'crawl': {
      const retailerId = args[0];
      if (!retailerId) {
        logger.error('Usage: ts-node src/app/main.ts crawl <retailer-id> [region-code]');
        process.exit(1);
      }

      const regionFilter = args[1];

      const outputDir = join(__dirname, '..', '..', 'output');
      const repo = new FlyerRepository(outputDir, logger);
      await repo.load();

      const normalizer = new Normalizer();
      const downloader = new PdfDownloader(logger);
      const config = ctx.configRegistry.get(retailerId);

      if (regionFilter && !(regionFilter in config.regions)) {
        logger.error(`[Main] Region "${regionFilter}" not found in ${retailerId}. Available: ${Object.keys(config.regions).join(', ')}`);
        process.exit(1);
      }

      const strategy = ctx.strategyRegistry.get(config);
      const browser = await ctx.browserManager.launch();

      logger.info(`[Main] Starting crawl for ${retailerId}${regionFilter ? ` (region: ${regionFilter})` : ''}`);
      const result = await strategy.extract(config, { browser, crawlId: randomUUID(), regionFilter });
      logger.info(`[Main] Extraction complete — ${result.assets.length} assets found`);

      let downloaded = 0;
      let skipped = 0;
      let failed = 0;

      for (const asset of result.assets) {
        if (repo.existsBySlug(asset.slug, retailerId)) {
          logger.info(`  [skip]     ${asset.slug} (${asset.region}) — already downloaded`);
          skipped++;
          continue;
        }

        if (asset.imageUrls && asset.imageUrls.length > 0) {
          // Image-based flyer (e.g. iPaper)
          logger.info(`  [download] ${asset.slug} (${asset.region}) — ${asset.imageUrls.length} pages`);
          const slugDir = join(outputDir, 'images', retailerId, asset.region, asset.slug);
          let pagesFailed = 0;

          for (let i = 0; i < asset.imageUrls.length; i++) {
            const pageNum = String(i + 1).padStart(3, '0');
            const destPath = join(slugDir, `page-${pageNum}.jpg`);
            try {
              await downloader.download(asset.imageUrls[i], destPath);
            } catch (err) {
              const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
              logger.warn(`  [page-fail] ${asset.slug} page ${i + 1} — ${msg}`);
              pagesFailed++;
            }
          }

          const pagesOk = asset.imageUrls.length - pagesFailed;
          if (pagesOk === 0) {
            logger.error(`  [failed]   ${asset.slug} — all pages failed`);
            failed++;
            continue;
          }

          const flyer = normalizer.normalize(asset, config);
          flyer.downloaded_at = new Date().toISOString();
          flyer.local_path = slugDir;
          await repo.save(flyer);
          logger.info(`  [saved]    ${asset.slug} — ${pagesOk}/${asset.imageUrls.length} pages`);
          downloaded++;
          continue;
        }

        if (!asset.pdfUrl) {
          logger.warn(`  [no-pdf]   ${asset.slug} (${asset.region}) — no PDF URL`);
          failed++;
          continue;
        }

        try {
          const destPath = downloader.buildDestPath(outputDir, retailerId, asset.region, asset.slug);
          logger.info(`  [download] ${asset.slug} (${asset.region})`);
          const { sha256, sizeBytes } = await downloader.download(asset.pdfUrl, destPath);

          const flyer = normalizer.normalize(asset, config);
          flyer.sha256 = sha256;
          flyer.downloaded_at = new Date().toISOString();
          flyer.local_path = destPath;

          await repo.save(flyer);
          logger.info(
            `  [saved]    ${asset.slug} — ${(sizeBytes / 1024 / 1024).toFixed(1)} MB  sha256=${sha256.slice(0, 8)}...`,
          );
          downloaded++;
        } catch (err) {
          const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
          logger.error(`  [failed]   ${asset.slug} (${asset.region}) — ${msg}`);
          failed++;
        }
      }

      logger.info(
        `[Main] Done — ${downloaded} downloaded, ${skipped} skipped (already existed), ${failed} failed`,
      );
      logger.info(`[Main] Output directory: ${outputDir}`);
      break;
    }

    case 'schedule': {
      ctx.scheduler.start();
      logger.info('[Main] Scheduler running. Press Ctrl+C to stop.');
      await new Promise<void>(resolve => {
        process.on('SIGINT', resolve);
        process.on('SIGTERM', resolve);
      });
      ctx.scheduler.stop();
      break;
    }

    case 'list': {
      const configs = ctx.configRegistry.getAll();
      logger.info(`[Main] ${configs.length} retailer config(s) loaded:`);
      for (const c of configs) {
        const regionCount = Object.keys(c.regions).length;
        const regionCodes = Object.keys(c.regions).join(', ');
        logger.info(
          `  ${c.retailer_id.padEnd(20)} strategy=${c.strategy.padEnd(12)} enabled=${c.enabled}  regions=${regionCount} (${regionCodes})`,
        );
      }
      break;
    }

    default:
      logger.info(
        'Usage: ts-node src/app/main.ts <command> [args]\n' +
          '  crawl <retailer-id> [region-code]   Run extraction and download PDFs\n' +
          '  schedule                             Start the cron scheduler\n' +
          '  list                                 Show all loaded retailer configs',
      );
  }

  await ctx.browserManager.close();
}

main().catch(err => {
  console.error('[FATAL]', err);
  process.exit(1);
});
