import { describe, expect, it } from "vitest";
import { documentModifiedLabel, documentModifiedTime } from "./documentTime";

describe("document modified labels", () => {
  it("keeps typing, save receipts and immediate reload in the first five minutes stable", () => {
    const now = new Date(2026, 8, 10, 12).getTime();
    for (const age of [0, 1000, 30_000, 59_999, 60_000, 299_999]) {
      expect(documentModifiedLabel(now - age, now)).toBe("刚刚");
    }
    expect(documentModifiedLabel(now - 300_000, now)).toBe("5 分钟前");
  });
  it("uses calendar days across month boundaries and protects invalid timestamps", () => {
    const now = new Date(2026, 8, 1, 12).getTime();
    expect(documentModifiedLabel(new Date(2026, 7, 31, 23).getTime(), now)).toBe("12 小时前");
    expect(documentModifiedLabel(new Date(2026, 7, 31, 11).getTime(), now)).toBe("昨天");
    expect(documentModifiedLabel(new Date(2026, 7, 30, 23).getTime(), now)).toBe("2026-08-30");
    expect(documentModifiedLabel(NaN, now)).toBe("时间未知");
    expect(documentModifiedLabel(1e20, now)).toBe("时间未知");
  });
  it.each([
    [5, "5 分钟前", 10], [29, "25 分钟前", 30], [30, "30 分钟前", 45],
    [59, "45 分钟前", 60], [60, "1 小时前", 120], [359, "5 小时前", 360],
    [360, "6 小时前", 540], [1439, "21 小时前", 1440]
  ])("at age %d min updates only at the next coarser bucket", (minutes, label, next) => {
    const timestamp = new Date(2026, 8, 10, 12).getTime();
    expect(documentModifiedTime(timestamp, timestamp + Number(minutes) * 60_000)).toMatchObject({ label, nextChangeAt: timestamp + Number(next) * 60_000 });
  });
  it("stops ticking stable dates and updates yesterday at local midnight", () => {
    const now = new Date(2026, 8, 2, 14).getTime();
    expect(documentModifiedTime(new Date(2026, 8, 1, 13).getTime(), now).nextChangeAt).toBe(new Date(2026, 8, 3).getTime());
    expect(documentModifiedTime(new Date(2026, 7, 20).getTime(), now).nextChangeAt).toBeUndefined();
  });
});
