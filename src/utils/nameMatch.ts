export const plain = (text: string) => text.normalize("NFKC").toLocaleLowerCase();

/** Lower is closer: the start of a name, then anywhere in it; words may be typed in any order. */
export function closeness(name: string, terms: readonly string[]): number | null {
  const text = plain(name);
  if (!terms.every(term => text.includes(term))) return null;
  return text.startsWith(terms[0]) ? 0 : 1;
}
