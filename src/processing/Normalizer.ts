import type { RawAsset, Flyer, RetailerConfig } from '../models/types';

export class Normalizer {
  normalize(asset: RawAsset, config: RetailerConfig): Flyer {
    return {
      retailer_id: config.retailer_id,
      region: asset.region,
      slug: asset.slug,
      title: asset.title ?? `${config.display_name} Flyer`,
      url: asset.sourceUrl,
      pdf_url: asset.pdfUrl,
      image_urls: asset.imageUrls,
      start_date: asset.startDate,
      end_date: asset.endDate,
      discovered_at: new Date().toISOString(),
      selectors_version: config.extraction.selectors_version,
    };
  }
}
