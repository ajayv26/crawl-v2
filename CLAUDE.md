# crawler-v2

Config-driven, plugin-based multi-retailer web crawler that extracts and downloads product flyers/catalogs as PDFs.

## Tech Stack

- **Language:** TypeScript 5.4, strict mode, CommonJS, ES2020 target
- **Runtime:** Node.js 20+
- **Browser:** Playwright (Chromium) — headless, user-agent rotation
- **HTTP:** Axios for API calls
- **Config:** YAML retailer configs via js-yaml
- **Scheduling:** node-cron (local) — designed for cloud migration

## Directory Layout

```
src/
  app/             # CLI entry (main.ts: crawl/schedule/list) + DI bootstrap
  config/          # Global constants (retry, browser, queue, concurrency)
  core/
    engine/        # ConcurrencyLimiter (semaphore)
    interfaces/    # IExtractionStrategy, ILogger, IQueue, IScheduler, IStorage
    registry/      # ConfigRegistry (YAML loader) + StrategyRegistry (plugin map)
  models/          # types.ts — all interfaces and type definitions
  primitives/      # BrowserManager, RetryEngine, ScrollingNavigator, SelectorEngine
  processing/      # Normalizer (RawAsset→Flyer), PdfDownloader (streaming + SHA256)
  queue/           # InMemoryQueue (3-lane priority queue)
  scheduler/       # LocalScheduler (cron-based)
  storage/         # FlyerRepository (JSON+CSV index), LocalFileStorage (IStorage)
  strategies/      # Extraction strategy implementations
    pdf-api/       # PdfApiStrategy — Playwright nav + API call per flyer

retailers/         # YAML configs per retailer (e.g. lidl.yaml)
output/            # Downloaded PDFs + metadata (gitignored)
  pdfs/{retailer}/{region}/
  flyers.json      # Dedup index by slug
  flyers.csv       # Append-only audit log
  sha256-index.json
```

## Architecture

**Strategy Pattern** — each extraction method is an `IExtractionStrategy`:
1. `ConfigRegistry` loads + validates all `retailers/*.yaml` files
2. `StrategyRegistry` maps `config.strategy` string → class instance
3. Strategy: navigate browser → discover flyer URLs → call API → return `RawAsset[]`
4. `Normalizer`: `RawAsset[]` → `Flyer[]`
5. `PdfDownloader`: stream PDF, compute SHA256, write via `IStorage`
6. `FlyerRepository`: dedup by slug, persist JSON+CSV

**Adding a new strategy:** implement `IExtractionStrategy`, register in `bootstrap()`.

**Deduplication:** slug-based for flyers + SHA256-based for PDF files.

## Commands

```bash
npm run list                    # list all loaded retailer configs
npm run crawl -- <retailer-id> # crawl a single retailer (e.g. lidl-de)
npm run schedule               # start cron scheduler for all enabled retailers
npm run build                  # tsc compile → dist/
npm run typecheck              # tsc --noEmit (no emit)
```

## Retailer Config (YAML)

Required fields: `retailer_id`, `display_name`, `strategy`, `enabled`, `priority`, `schedule`, `regions`, `extraction`.
Each region has: `region_id`, `catalog_url`, `api_endpoint` (strategy-dependent).

See `retailers/lidl.yaml` for a complete example.

## What NOT to Do

- No direct browser/HTTP calls outside strategy modules — keep network logic in `strategies/`
- No `console.log` — use the logger utility
- No hardcoded URLs, credentials, or region IDs — all in YAML config or env
- Don't bypass `IStorage` — all file writes go through `LocalFileStorage` (ready for S3/Blob migration)
- Don't add cloud SDK calls (Azure, AWS) directly — the interfaces are the migration boundary
- No `any` in TypeScript
- No test files with `xit`/`xdescribe` without a comment
