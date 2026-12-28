export type DiffKind = "equal" | "delete" | "insert";

export interface DiffPart {
  kind: DiffKind;
  text: string;
  hunkId: number | null;
}

export interface FormattingFilteredDiff {
  parts: DiffPart[];
  ignoredHunkCount: number;
}

interface RawDiffPart {
  kind: DiffKind;
  text: string;
}

function tokenize(text: string): string[] {
  return text.match(/\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}_]+|./gu) ?? [];
}

function coordinate(map: Map<number, number>, key: number): number {
  return map.get(key) ?? Number.NEGATIVE_INFINITY;
}

function mergeAdjacent(parts: RawDiffPart[]): RawDiffPart[] {
  const merged: RawDiffPart[] = [];
  for (const part of parts) {
    const previous = merged.at(-1);
    if (previous?.kind === part.kind) previous.text += part.text;
    else merged.push({ ...part });
  }
  return merged.filter((part) => part.text.length > 0);
}

function assignHunkIds(parts: RawDiffPart[]): DiffPart[] {
  let hunkId = 0;
  let editing = false;
  return mergeAdjacent(parts).map((part) => {
    if (part.kind === "equal") {
      editing = false;
      return { ...part, hunkId: null };
    }
    if (!editing) hunkId += 1;
    editing = true;
    return { ...part, hunkId };
  });
}

function backtrack(
  trace: Map<number, number>[],
  original: string[],
  revised: string[]
): RawDiffPart[] {
  let x = original.length;
  let y = revised.length;
  const reversed: RawDiffPart[] = [];

  for (let distance = trace.length - 1; distance >= 0; distance -= 1) {
    const vector = trace[distance];
    const diagonal = x - y;
    const previousDiagonal =
      diagonal === -distance ||
      (diagonal !== distance && coordinate(vector, diagonal - 1) < coordinate(vector, diagonal + 1))
        ? diagonal + 1
        : diagonal - 1;
    const previousX = coordinate(vector, previousDiagonal);
    const previousY = previousX - previousDiagonal;

    while (x > previousX && y > previousY) {
      reversed.push({ kind: "equal", text: original[x - 1] });
      x -= 1;
      y -= 1;
    }
    if (distance === 0) break;
    if (x === previousX) {
      reversed.push({ kind: "insert", text: revised[y - 1] });
      y -= 1;
    } else {
      reversed.push({ kind: "delete", text: original[x - 1] });
      x -= 1;
    }
  }

  return mergeAdjacent(reversed.reverse());
}

export function diffText(originalText: string, revisedText: string): DiffPart[] {
  const original = tokenize(originalText);
  const revised = tokenize(revisedText);
  const maximumDistance = original.length + revised.length;
  let vector = new Map<number, number>([[1, 0]]);
  const trace: Map<number, number>[] = [];

  for (let distance = 0; distance <= maximumDistance; distance += 1) {
    trace.push(new Map(vector));

    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      let x: number;
      if (
        diagonal === -distance ||
        (diagonal !== distance && coordinate(vector, diagonal - 1) < coordinate(vector, diagonal + 1))
      ) {
        x = coordinate(vector, diagonal + 1);
      } else {
        x = coordinate(vector, diagonal - 1) + 1;
      }
      let y = x - diagonal;
      while (x < original.length && y < revised.length && original[x] === revised[y]) {
        x += 1;
        y += 1;
      }
      vector.set(diagonal, x);
      if (x >= original.length && y >= revised.length) {
        const rawParts = backtrack(trace, original, revised);
        return assignHunkIds(rawParts);
      }
    }
  }
  return [{ kind: "delete", text: originalText, hunkId: 1 }, { kind: "insert", text: revisedText, hunkId: 1 }];
}

function withoutWhitespace(value: string): string {
  return value.replace(/\s/gu, "");
}

export function filterFormattingOnlyHunks(parts: DiffPart[]): FormattingFilteredDiff {
  const hunkText = new Map<number, { deleted: string; inserted: string }>();
  for (const part of parts) {
    if (part.hunkId === null) continue;
    const text = hunkText.get(part.hunkId) ?? { deleted: "", inserted: "" };
    if (part.kind === "delete") text.deleted += part.text;
    if (part.kind === "insert") text.inserted += part.text;
    hunkText.set(part.hunkId, text);
  }
  const formattingOnlyIds = new Set(
    [...hunkText.entries()]
      .filter(([, text]) =>
        text.deleted !== text.inserted &&
        withoutWhitespace(text.deleted) === withoutWhitespace(text.inserted)
      )
      .map(([hunkId]) => hunkId)
  );
  const filtered: RawDiffPart[] = [];
  for (const part of parts) {
    if (part.hunkId === null || !formattingOnlyIds.has(part.hunkId)) {
      filtered.push({ kind: part.kind, text: part.text });
    } else if (part.kind === "delete") {
      filtered.push({ kind: "equal", text: part.text });
    }
  }
  return {
    parts: assignHunkIds(filtered),
    ignoredHunkCount: formattingOnlyIds.size
  };
}

export function diffHunkIds(parts: DiffPart[]): number[] {
  return [...new Set(parts.flatMap((part) => (part.hunkId === null ? [] : [part.hunkId])))];
}

export function applySelectedDiff(parts: DiffPart[], selectedHunkIds: ReadonlySet<number>): string {
  return parts
    .filter((part) => {
      if (part.kind === "equal" || part.hunkId === null) return true;
      const accepted = selectedHunkIds.has(part.hunkId);
      return part.kind === "insert" ? accepted : !accepted;
    })
    .map((part) => part.text)
    .join("");
}

export function inferSelectedDiffHunks(parts: DiffPart[], appliedText: string): Set<number> {
  type Segment =
    | { kind: "equal"; text: string }
    | { kind: "hunk"; hunkId: number; original: string; revised: string };
  const segments: Segment[] = [];
  for (const part of parts) {
    if (part.hunkId === null || part.kind === "equal") {
      segments.push({ kind: "equal", text: part.text });
      continue;
    }
    const previous = segments.at(-1);
    const segment =
      previous?.kind === "hunk" && previous.hunkId === part.hunkId
        ? previous
        : { kind: "hunk" as const, hunkId: part.hunkId, original: "", revised: "" };
    if (segment !== previous) segments.push(segment);
    if (part.kind === "delete") segment.original += part.text;
    if (part.kind === "insert") segment.revised += part.text;
  }

  const failed = new Set<string>();
  function resolve(segmentIndex: number, offset: number): Set<number> | null {
    const cacheKey = `${segmentIndex}:${offset}`;
    if (failed.has(cacheKey)) return null;
    if (segmentIndex === segments.length) {
      return offset === appliedText.length ? new Set() : null;
    }
    const segment = segments[segmentIndex];
    if (segment.kind === "equal") {
      if (appliedText.startsWith(segment.text, offset)) {
        const resolved = resolve(segmentIndex + 1, offset + segment.text.length);
        if (resolved) return resolved;
      }
    } else {
      if (appliedText.startsWith(segment.revised, offset)) {
        const accepted = resolve(segmentIndex + 1, offset + segment.revised.length);
        if (accepted) {
          accepted.add(segment.hunkId);
          return accepted;
        }
      }
      if (appliedText.startsWith(segment.original, offset)) {
        const retained = resolve(segmentIndex + 1, offset + segment.original.length);
        if (retained) return retained;
      }
    }
    failed.add(cacheKey);
    return null;
  }

  return resolve(0, 0) ?? new Set();
}
