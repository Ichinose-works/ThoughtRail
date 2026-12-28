import type { EmbeddingIndexStatus } from "../types";

export function localCalendarDateKey(date = new Date()): string {
  const year = date.getFullYear().toString().padStart(4, "0");
  const month = (date.getMonth() + 1).toString().padStart(2, "0");
  const day = date.getDate().toString().padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isLocalEmbeddingEndpoint(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

export function embeddingMaintenanceFailure(status: EmbeddingIndexStatus): string | null {
  if (status.maintenanceState !== "failed") return null;
  return status.lastMaintenanceError?.trim() || "语义索引自动更新失败";
}

export function shouldPollEmbeddingMaintenance(status: EmbeddingIndexStatus): boolean {
  return status.maintenanceState === "updating";
}
