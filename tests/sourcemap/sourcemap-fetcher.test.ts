import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { SourceMapFetcher } from "../../src/sourcemap/internal/sourcemap-fetcher.js";

describe("SourceMapFetcher", () => {
  test("extracts sourceMappingURL correctly from code comments", () => {
    const code = "console.log('hi');\n//# sourceMappingURL=app.js.map";
    assert.equal(SourceMapFetcher.extractSourceMappingUrl(code), "app.js.map");

    const deprecatedSyntax =
      "console.log('hi');\n//@ sourceMappingURL=app.js.map";
    assert.equal(
      SourceMapFetcher.extractSourceMappingUrl(deprecatedSyntax),
      "app.js.map"
    );
  });

  test("resolves relative and absolute map URLs correctly", () => {
    const resolved = SourceMapFetcher.resolveMapUrl(
      "https://example.com/assets/app.js",
      "app.js.map"
    );
    assert.equal(resolved, "https://example.com/assets/app.js.map");
  });

  test("parses inline base64 data URIs correctly", async () => {
    const rawMap = JSON.stringify({
      version: 3,
      sources: ["test.ts"],
      mappings: "",
    });
    const b64 = Buffer.from(rawMap).toString("base64");
    const dataUri = `data:application/json;base64,${b64}`;

    const res = await SourceMapFetcher.fetchMap(dataUri);
    assert.equal(res.success, true);
    if (res.success) {
      assert.equal(res.mapData.version, 3);
      assert.deepEqual(res.mapData.sources, ["test.ts"]);
    }
  });

  test("buildDefaultMapUrl strips query/hash and appends .map to pathname", () => {
    assert.equal(
      SourceMapFetcher.buildDefaultMapUrl(
        "https://devtest3.buildingqm.com/public/zims/prods/finder/chunk/index-page-vue.page.js?ec3742fe0948065be171#hash"
      ),
      "https://devtest3.buildingqm.com/public/zims/prods/finder/chunk/index-page-vue.page.js.map"
    );
    assert.equal(
      SourceMapFetcher.buildDefaultMapUrl(
        "chrome-extension://abcdef/assets/app.js?v=1"
      ),
      "chrome-extension://abcdef/assets/app.js.map"
    );
    const dataUri = "data:application/json;base64,e30=";
    assert.equal(SourceMapFetcher.buildDefaultMapUrl(dataUri), dataUri);
  });

  test("fetchMap classifies 200 HTML/JS fallback and non-SourceMap JSON as INVALID_MAP", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response("console.log('not a map');", {
          status: 200,
          headers: { "content-type": "application/javascript; charset=utf-8" },
        })) as any;
      const jsRes = await SourceMapFetcher.fetchMap(
        "https://example.com/a.js.map"
      );
      assert.equal(jsRes.success, false);
      if (!jsRes.success) {
        assert.equal(jsRes.reason, "INVALID_MAP");
      }

      globalThis.fetch = (async () =>
        new Response('{"hello":"world"}', {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as any;
      const badJsonRes = await SourceMapFetcher.fetchMap(
        "https://example.com/b.js.map"
      );
      assert.equal(badJsonRes.success, false);
      if (!badJsonRes.success) {
        assert.equal(badJsonRes.reason, "INVALID_MAP");
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
