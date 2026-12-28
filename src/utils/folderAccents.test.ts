import { describe, expect, it } from "vitest";
import { FolderAccentSession, stableFolderHue } from "./folderAccents";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const folder = (n: number, rank = n) => ({ id: uuid(n), name: String(n), parentId: null, treeRank: rank, createdAt: n });
function memory() {
  const map = new Map<string, string>();
  return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
}
const hue = (color: string) => Number(color.match(/hsl\((\d+)/)![1]);
const distance = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
describe("stable folder presentation colours", () => {
  it("reassigns an old near-identical cache including parent-child edges and survives stale windows", () => {
    const storage = memory(), key = `thoughtrail.folder-colors.v1.${uuid(90)}`;
    const folders = [folder(1), { ...folder(2), parentId: uuid(1) }, { ...folder(3), parentId: uuid(1) }, folder(4)];
    storage.setItem(key, JSON.stringify({ version: 1, hues: folders.map(folder => [folder.id, 20]) }));
    const stale = new FolderAccentSession(uuid(90), storage), current = new FolderAccentSession(uuid(90), storage);
    expect(new Set([...current.assign(folders).values()]).size).toBe(1);
    const colors = current.reassign(folders);
    for (const [a, b] of [[1, 2], [1, 3], [2, 3], [3, 4]]) {
      expect(distance(hue(colors.get(uuid(a))!), hue(colors.get(uuid(b))!))).toBeGreaterThanOrEqual(50);
    }
    stale.persist();
    expect(stale.assign(folders)).toEqual(colors);
    expect(new FolderAccentSession(uuid(90), storage).assign([...folders].reverse())).toEqual(colors);
  });
  it("uses the UUID and keeps existing colours when inserting between siblings, renaming, moving and restarting", () => {
    const storage = memory();
    const session = new FolderAccentSession(uuid(90), storage);
    const original = session.assign([folder(1, 0), folder(2, 2)]);
    session.persist();
    const expanded = [folder(1, 0), folder(3, 1), folder(2, 2)];
    const colours = session.assign(expanded);
    expect(colours.get(uuid(1))).toBe(original.get(uuid(1)));
    expect(colours.get(uuid(2))).toBe(original.get(uuid(2)));
    for (const id of [uuid(1), uuid(2)]) expect(distance(hue(colours.get(uuid(3))!), hue(colours.get(id)!))).toBeGreaterThanOrEqual(70);
    session.persist();
    expect(new FolderAccentSession(uuid(90), storage).assign(expanded.map((f) => ({ ...f, name: "改名", parentId: uuid(91), treeRank: -f.treeRank })))).toEqual(colours);
    expect(stableFolderHue(uuid(1))).toBe(stableFolderHue(uuid(1).toUpperCase()));
  });
  it("keeps libraries isolated and merges assignments made by another window", () => {
    const storage = memory();
    const a = new FolderAccentSession(uuid(90), storage);
    const b = new FolderAccentSession(uuid(90), storage);
    const colours = a.assign([folder(1), folder(2)]); a.persist();
    expect(b.assign([folder(1), folder(2), folder(3)]).get(uuid(2))).toBe(colours.get(uuid(2))); b.persist();
    a.assign([folder(1), folder(2), folder(4)]); a.persist();
    expect(JSON.parse([...storage.map.values()][0]).hues).toHaveLength(4);
    const other = new FolderAccentSession(uuid(91), storage); other.assign([folder(1)]); other.persist();
    expect(storage.map.size).toBe(2);
  });
  it.each(["broken", JSON.stringify({ version: 0, hues: [[uuid(1), 17]] }), "x".repeat(300_001)])("safely replaces damaged or unsupported storage", (raw) => {
    const storage = memory(); storage.setItem(`thoughtrail.folder-colors.v1.${uuid(90)}`, raw);
    const result = new FolderAccentSession(uuid(90), storage).assign([folder(1), folder(2)]);
    expect(result).toEqual(new FolderAccentSession(uuid(90), null).assign([folder(1), folder(2)]));
  });
  it("keeps usable deterministic colours when preference storage throws", () => {
    const session = new FolderAccentSession(uuid(90), { getItem() { throw Error("denied"); }, setItem() { throw Error("denied"); } });
    expect(session.assign([folder(1)]).get(uuid(1))).toContain("hsl(");
    expect(() => session.persist()).not.toThrow();
  });
});
