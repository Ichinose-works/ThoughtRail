import { describe, expect, it } from "vitest";
import type { EmbeddingIndexStatus } from "../types";
import {
  embeddingMaintenanceFailure,
  isLocalEmbeddingEndpoint,
  localCalendarDateKey,
  shouldPollEmbeddingMaintenance
} from "./embeddingMaintenance";

function status(
  maintenanceState: EmbeddingIndexStatus["maintenanceState"],
  lastMaintenanceError: string | null = null
): EmbeddingIndexStatus {
  return {
    totalDocumentCount: 1,
    indexedDocumentCount: 1,
    outdatedDocumentCount: 0,
    expectedChunkCount: 1,
    chunkCount: 1,
    storedChunkCount: 1,
    dimensions: 1024,
    lastIndexedAt: 1,
    storedModels: ["embedding-model"],
    maintenanceState,
    lastCheckedLocalDate: "2026-09-01",
    lastMaintenanceError,
    indexCoreVersion: 1,
    successfulCoreVersion: 1
  };
}

describe("embedding maintenance presentation", () => {
  it("uses the host local calendar date instead of a UTC slice", () => {
    expect(localCalendarDateKey(new Date(2026, 8, 1, 0, 15))).toBe("2026-09-01");
  });

  it("allows automatic document embedding only on the local machine", () => {
    expect(isLocalEmbeddingEndpoint("http://localhost:11434")).toBe(true);
    expect(isLocalEmbeddingEndpoint("http://127.0.0.1:11434/")).toBe(true);
    expect(isLocalEmbeddingEndpoint("http://[::1]:11434")).toBe(true);
    expect(isLocalEmbeddingEndpoint("http://192.168.1.20:11434")).toBe(false);
    expect(isLocalEmbeddingEndpoint("https://embedding.example.com")).toBe(false);
  });

  it("polls only while another window is actively updating", () => {
    expect(shouldPollEmbeddingMaintenance(status("updating"))).toBe(true);
    expect(shouldPollEmbeddingMaintenance(status("updated"))).toBe(false);
  });

  it("shows a bounded fallback only for failed maintenance", () => {
    expect(embeddingMaintenanceFailure(status("failed", " Ollama 不可用 ")))
      .toBe("Ollama 不可用");
    expect(embeddingMaintenanceFailure(status("up_to_date"))).toBeNull();
  });
});
