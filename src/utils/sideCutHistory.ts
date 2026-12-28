import { ChangeSet, Text } from "@codemirror/state";

/** Comparable form of editor changes; it survives the history cache kept across tab switches. */
export const changeSignature = (changes: ChangeSet) => JSON.stringify(changes.toJSON());

/**
 * Signatures of a cut that removes `ranges` from `before` at once, and of the undo that puts
 * them back. The main editor's undo and redo of that cut carry exactly these changes.
 */
export function cutSignatures(before: string, ranges: readonly { from: number; to: number }[]) {
  const cut = ChangeSet.of(ranges.map(({ from, to }) => ({ from, to })), before.length);
  return { cut: changeSignature(cut), restore: changeSignature(cut.invert(Text.of(before.split("\n")))) };
}
