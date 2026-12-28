import type { ImageAsset } from "../types";

/** Sent by an editor that shows an image the window has not listed yet. */
export const IMAGE_ASSETS_MISSING_EVENT = "thoughtrail-image-assets-missing";

/** Assets this window imported, numbered in completion order. */
export type RecentImageImports = Map<string, { sequence: number; asset: ImageAsset }>;

export function recordImageImport(imports: RecentImageImports, asset: ImageAsset, sequence: number) {
  imports.set(asset.id, { sequence, asset });
}

/**
 * A list read can start before a paste finishes and answer after it. Keep the
 * imports that completed after the read started; drop the older entries, which
 * the read already saw or which were removed since.
 */
export function mergeRecentImageImports(listed: readonly ImageAsset[], imports: RecentImageImports, importedBeforeRead: number) {
  const present = new Set(listed.map(asset => asset.id));
  const merged = [...listed];
  for (const [id, entry] of imports) {
    if (entry.sequence <= importedBeforeRead) { imports.delete(id); continue; }
    if (!present.has(id)) { merged.push(entry.asset); present.add(id); }
  }
  return merged;
}

export const IMAGE_ASSET_RELOAD_DELAYS = [300, 2000, 6000, 20000] as const;

/**
 * Refreshes the window's asset list when an editor shows an image the list does
 * not contain yet, with a short backoff. Unknown ids that stay missing (deleted
 * or private assets) stop retrying until another editor reports a new set.
 */
export class MissingImageAssetReloader {
  private wanted = new Set<string>();
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private disposed = false;

  constructor(private readonly reload: () => Promise<readonly ImageAsset[] | null>) {}

  request(assetIds: readonly string[]) {
    if (this.disposed) return;
    let added = false;
    for (const id of assetIds) if (!this.wanted.has(id)) { this.wanted.add(id); added = true; }
    if (!added) return;
    this.attempt = 0;
    if (!this.running) this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    const delay = IMAGE_ASSET_RELOAD_DELAYS[this.attempt];
    if (delay === undefined || !this.wanted.size) { this.wanted.clear(); return; }
    this.timer = setTimeout(() => void this.run(), delay);
  }

  private async run() {
    this.timer = undefined;
    if (this.disposed) return;
    this.running = true;
    let assets: readonly ImageAsset[] | null = null;
    try { assets = await this.reload(); } catch { assets = null; }
    this.running = false;
    if (this.disposed) return;
    if (assets) for (const asset of assets) this.wanted.delete(asset.id);
    this.attempt += 1;
    this.schedule();
  }

  dispose() { this.disposed = true; clearTimeout(this.timer); this.wanted.clear(); }
}
