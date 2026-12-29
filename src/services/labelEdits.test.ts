import { expect, it } from "vitest";
import { mergeTagEdit } from "./labelEdits";

it("applies only what was changed here to labels another window has changed since", () => {
  expect(mergeTagEdit(["渡口", "夜班"], ["渡口", "夜班"], ["渡口", "采写"])).toEqual(["渡口", "采写"]);
  // Another window added 船工 and removed 夜班 meanwhile.
  expect(mergeTagEdit(["渡口", "船工"], ["渡口", "夜班"], ["夜班", "采写"])).toEqual(["船工", "采写"]);
  expect(mergeTagEdit(["渡口", "采写"], ["渡口"], ["渡口", "采写"])).toEqual(["渡口", "采写"]);
});
