import { describe, expect, it } from "vitest";
import { parseBatchTagInput } from "./BatchTagDialog";

describe("parseBatchTagInput", () => {
  it("accepts commas and lines while normalizing duplicate hashes", () => {
    expect(parseBatchTagInput("#故事， 时间\n故事, 日本語")).toEqual(["故事", "时间", "日本語"]);
  });
});
