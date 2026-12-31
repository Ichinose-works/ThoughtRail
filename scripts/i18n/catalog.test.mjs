import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { interfaceMessages, nativeMessages, ROOT } from "./messages.mjs";

const places = text => new Set([...text.matchAll(/\{(\d+)/g)].map(match => match[1]));

/** New or changed Chinese text needs its English in the same change; text that is gone takes its English with it. */
it.each([
  ["en.json", interfaceMessages],
  ["en.native.json", nativeMessages]
])("src/i18n/%s matches the source", (file, collect) => {
  const catalog = JSON.parse(readFileSync(`${ROOT}/src/i18n/${file}`, "utf8")), messages = collect();
  expect([...messages].filter(([text]) => !catalog[text]).map(([text, used]) => `${JSON.stringify(text)}: "", // ${used[0]}`), "untranslated").toEqual([]);
  expect(Object.keys(catalog).filter(text => !messages.has(text)), "no longer used").toEqual([]);
  expect(Object.entries(catalog).filter(([text, english]) => !places(english).isSubsetOf(places(text)) || /[\u3000-\u303f\uff00-\uff60]/.test(english))
    .map(([, english]) => english), "unknown {places} or Chinese punctuation").toEqual([]);
}, 30_000);
