import type { DocumentViewState } from "../types";
export interface DocumentVisit { documentId: string; view?: DocumentViewState }

export class DocumentNavigationHistory {
  entries: DocumentVisit[] = [];
  index = -1;
  record(origin: DocumentVisit | null, target: DocumentVisit) {
    if (origin?.documentId === target.documentId) return;
    if (origin) {
      if (this.index < 0) { this.entries = [origin]; this.index = 0; }
      else this.entries[this.index] = origin;
    }
    this.entries = this.entries.slice(0, this.index + 1);
    this.entries.push(target);
    if (this.entries.length > 100) this.entries.shift();
    this.index = this.entries.length - 1;
  }
  target(direction: -1 | 1, exists: (id: string) => boolean): number | null {
    for (let i = this.index + direction; i >= 0 && i < this.entries.length; i += direction) {
      if (exists(this.entries[i].documentId)) return i;
    }
    return null;
  }
  arrive(index: number, origin: DocumentVisit | null) {
    if (origin && this.index >= 0) this.entries[this.index] = origin;
    this.index = index;
  }
}
