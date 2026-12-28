interface FolderColorInput { id: string; parentId: string | null; rank?: string; treeRank?: number; createdAt?: number }
interface ColorStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIMIT = 5000;
const MAX_BYTES = 300_000;

export function stableFolderHue(id: string): number {
  let hash = 2166136261;
  for (const character of id.toLowerCase()) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  hash ^= hash >>> 16;
  return (hash >>> 0) % 360;
}
export function folderAccent(id: string, hue = stableFolderHue(id)): string {
  return id === "inbox" ? "#df7c20" : `hsl(${hue} 50% var(--folder-marker-lightness, 66%))`;
}
function distance(a: number, b: number) { const delta = Math.abs(a - b); return Math.min(delta, 360 - delta); }
function defaultStorage(): ColorStorage | null { try { return window.localStorage; } catch { return null; } }

/** Presentation cache only: a new sibling can avoid its neighbours without recolouring old UUIDs. */
export class FolderAccentSession {
  private hues = new Map<string, number>();
  private key: string | null;
  private lastWritten = "";
  private generation = "";
  constructor(libraryId: string | null, private storage = defaultStorage()) {
    this.key = libraryId && UUID.test(libraryId) ? `thoughtrail.folder-colors.v1.${libraryId.toLowerCase()}` : null;
    this.mergeStored();
  }
  private mergeStored() {
    try {
      const raw = this.key && this.storage?.getItem(this.key);
      if (!raw || raw.length > MAX_BYTES) return;
      const value = JSON.parse(raw);
      if (value?.version !== 1 || !Array.isArray(value.hues) || value.hues.length > LIMIT) return;
      const generation = typeof value.generation === "string" && value.generation.length <= 64 ? value.generation : "";
      if (generation !== this.generation) { this.hues.clear(); this.generation = generation; }
      for (const entry of value.hues) {
        if (!Array.isArray(entry) || entry.length !== 2) continue;
        const [id, hue] = entry;
        if (typeof id === "string" && UUID.test(id) && Number.isInteger(hue) && hue >= 0 && hue < 360 && !this.hues.has(id)) this.hues.set(id, hue);
      }
    } catch { /* A broken/unavailable colour preference never blocks the library. */ }
  }
  assign(folders: readonly FolderColorInput[], merge = true): ReadonlyMap<string, string> {
    if (merge) this.mergeStored();
    const siblings = new Map<string | null, FolderColorInput[]>();
    for (const folder of folders) {
      const group = siblings.get(folder.parentId) ?? [];
      group.push(folder);
      siblings.set(folder.parentId, group);
    }
    const neighbours = new Map<string, string[]>();
    for (const group of siblings.values()) {
      group.sort((a, b) => (a.treeRank ?? 0) - (b.treeRank ?? 0) || (a.rank ?? "").localeCompare(b.rank ?? "") || a.id.localeCompare(b.id));
      group.forEach((folder, i) => neighbours.set(folder.id,
        [folder.parentId, group[i - 1]?.id, group[i + 1]?.id, ...(siblings.get(folder.id) ?? []).map(child => child.id)]
          .filter((id): id is string => Boolean(id))));
    }
    const ordered: FolderColorInput[] = [], visited = new Set<string>();
    const append = (folder: FolderColorInput) => {
      if (visited.has(folder.id)) return;
      visited.add(folder.id); ordered.push(folder);
      for (const child of siblings.get(folder.id) ?? []) append(child);
    };
    const ids = new Set(folders.map(folder => folder.id));
    for (const group of siblings.values()) for (const folder of group) if (!folder.parentId || !ids.has(folder.parentId)) append(folder);
    [...folders].sort((a, b) => a.id.localeCompare(b.id)).forEach(append);
    ordered.forEach((folder, index) => neighbours.set(folder.id, [...(neighbours.get(folder.id) ?? []),
      ...[ordered[index - 1]?.id, ordered[index + 1]?.id].filter((id): id is string => Boolean(id))]));
    for (const folder of ordered) {
      if (this.hues.has(folder.id)) continue;
      const nearby = (neighbours.get(folder.id) ?? []).map((id) => id === "inbox" ? 29 : this.hues.get(id)).filter((hue): hue is number => hue !== undefined);
      const base = stableFolderHue(folder.id);
      let best = base;
      let separation = -1;
      const assigned = [...new Set(this.hues.values())];
      for (let i = 0; i < 36; i++) {
        const candidate = (base + i * 137) % 360;
        const score = Math.min(180, ...nearby.map((hue) => distance(candidate, hue))) * 10
          + Math.min(180, ...assigned.map(hue => distance(candidate, hue)));
        if (score > separation) { best = candidate; separation = score; }
      }
      this.hues.set(folder.id, best);
    }
    return new Map(folders.map((folder) => [folder.id, folderAccent(folder.id, this.hues.get(folder.id))]));
  }
  reassign(folders: readonly FolderColorInput[]) {
    this.hues.clear(); this.generation = crypto.randomUUID();
    const colors = this.assign(folders, false);
    if (!this.persist(false)) throw new Error("无法写入文件夹颜色偏好，请检查配置存储权限。");
    return colors;
  }
  persist(merge = true): boolean {
    if (!this.key || !this.storage) return false;
    if (merge) this.mergeStored();
    const hues = [...this.hues].filter(([id]) => UUID.test(id)).slice(0, LIMIT);
    const raw = JSON.stringify({ version: 1, generation: this.generation, hues });
    if (raw === this.lastWritten) return true;
    try { this.storage.setItem(this.key, raw); this.lastWritten = raw; return true; } catch { return false; }
  }
}
