import assert from "node:assert/strict";
import test from "node:test";

import { formatUrlForDisplay } from "../../src/shared/url-display.ts";

test("formatUrlForDisplay 折叠 query 并保留 host + path", () => {
  const url = "https://www.google.com/search?q=a&sca_esv=1&ei=2#frag";
  const r = formatUrlForDisplay(url);
  assert.equal(r.short, "www.google.com/search?…(3)#…");
  assert.equal(r.full, url);
  assert.equal(r.collapsed, true);
});

test("formatUrlForDisplay 无 query/hash 时原样返回", () => {
  const url = "https://example.com/a/b";
  const r = formatUrlForDisplay(url);
  assert.equal(r.short, url);
  assert.equal(r.collapsed, false);
});

test("formatUrlForDisplay 非 http(s) 与非法 URL 原样返回", () => {
  for (const url of [
    "data:text/plain;base64,AAAA?x=1",
    "about:blank",
    "not a url",
    "",
  ]) {
    const r = formatUrlForDisplay(url);
    assert.equal(r.short, url);
    assert.equal(r.collapsed, false);
  }
});
