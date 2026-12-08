import assert from "node:assert/strict";
import test, { mock } from "node:test";

import {
  sanitizeDomSnapshot,
  sanitizeHeaders,
  sanitizeResponseBody,
  sanitizeText,
  sanitizeUrl,
} from "../../src/domain/privacy-policy.ts";

test("safe URLs retain regular query parameters and redact sensitive keys", () => {
  assert.equal(
    sanitizeUrl(
      "https://alice:secret@example.test/users/550e8400-e29b-41d4-a716-446655440000?token=abc&view=full#profile",
      "safe"
    ),
    "https://example.test/users/[ID]?token=[REDACTED]&view=full"
  );
});

test("strict URLs redact all query values", () => {
  assert.equal(
    sanitizeUrl(
      "https://alice:secret@example.test/users/550e8400-e29b-41d4-a716-446655440000?token=abc&view=full#profile",
      "strict"
    ),
    "https://example.test/users/[ID]?token=[REDACTED]&view=[REDACTED]"
  );
});

test("raw URLs remain unchanged", () => {
  const value = "https://alice:secret@example.test/path?token=abc#profile";
  assert.equal(sanitizeUrl(value, "raw"), value);
});

test("safe free text removes common credentials and personal identifiers", () => {
  const value =
    "Bearer top.secret-value user@example.test token=my-token card 4111 1111 1111 1111 https://alice:secret@example.test/callback?code=oauth-code";
  const result = sanitizeText(value, "safe");
  assert.doesNotMatch(
    result,
    /top\.secret-value|user@example\.test|my-token|4111|oauth-code|alice:secret/
  );
  assert.match(result, /REDACTED/);
});

test("safe headers redact credential headers and sanitize redirect URLs", () => {
  assert.deepEqual(
    sanitizeHeaders(
      {
        Authorization: "Bearer secret",
        "X-Api-Key": "api-secret",
        Location: "https://example.test/callback?code=oauth-code",
        "Content-Type": "application/json",
      },
      "safe"
    ),
    {
      Authorization: "[REDACTED:Authorization]",
      "X-Api-Key": "[REDACTED:X-Api-Key]",
      Location: "https://example.test/callback?code=[REDACTED]",
      "Content-Type": "application/json",
    }
  );
});

test("safe JSON response bodies redact nested sensitive keys", () => {
  const result = sanitizeResponseBody({
    body: JSON.stringify({
      user: { email: "user@example.test", accessToken: "secret" },
      ok: true,
    }),
    mimeType: "application/json",
    base64Encoded: false,
    mode: "safe",
  });

  assert.equal(result.bodyStatus, "captured");
  assert.deepEqual(JSON.parse(result.body ?? ""), {
    user: { email: "[REDACTED:email]", accessToken: "[REDACTED:accessToken]" },
    ok: true,
  });
});

test("safe mode never stores Base64 response bodies", () => {
  const result = sanitizeResponseBody({
    body: "c2VjcmV0",
    mimeType: "application/octet-stream",
    base64Encoded: true,
    mode: "safe",
  });

  assert.equal(result.bodyStatus, "redacted");
  assert.equal(result.body, undefined);
  assert.equal(result.redactionReason, "binary-body");
});

test("response bodies are truncated with original and retained byte counts", () => {
  const result = sanitizeResponseBody({
    body: "x".repeat(32 * 1024),
    mimeType: "text/plain",
    base64Encoded: false,
    mode: "raw",
    maxBytes: 16 * 1024,
  });
  assert.equal(result.truncated, true);
  assert.equal(result.originalByteLength, 32 * 1024);
  assert.equal(result.capturedByteLength, 16 * 1024);
  assert.match(result.body ?? "", /\[TRUNCATED\]$/);
});

test("static resource bodies are strictly capped at 4KB", () => {
  const result = sanitizeResponseBody({
    body: "console.log('test');\n" + "a".repeat(10 * 1024),
    mimeType: "application/javascript",
    resourceType: "Script",
    base64Encoded: false,
    mode: "safe",
    maxBytes: 256 * 1024,
  });
  assert.equal(result.truncated, true);
  assert.equal(result.capturedByteLength, 4 * 1024);
});

test("safe free text redacts quoted JSON credentials", () => {
  const result = sanitizeText(
    '{"password":"hunter2","access_token":"abc123","ok":true}',
    "safe"
  );
  assert.doesNotMatch(result, /hunter2|abc123/);
  assert.match(result, /REDACTED/);
});

test("malformed URL path encoding cannot bypass query redaction", () => {
  const result = sanitizeUrl(
    "https://alice:secret@example.test/%ZZ?code=oauth-secret#private",
    "safe"
  );
  assert.equal(result, "https://example.test/%ZZ?code=[REDACTED]");
});

test("sanitizeInteractionRecord redacts credentials in element attributes and metadata", () => {
  const record: Parameters<
    typeof import("../../src/domain/privacy-policy.ts").sanitizeInteractionRecord
  >[0] = {
    id: "int-1",
    sessionId: "sess-1",
    kind: "click",
    status: "confirmed",
    createdAt: Date.now(),
    page: {
      url: "https://example.test/page?token=secret",
      title: "User Password Title",
      frameId: 0,
    },
    input: { pointerType: "mouse", button: 0, isTrusted: true },
    coordinates: {
      clientX: 10,
      clientY: 20,
      pageX: 10,
      pageY: 20,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      viewport: { width: 1920, height: 1080 },
    },
    element: {
      tagName: "input",
      id: "user-password",
      classNames: ["btn", "password-class"],
      attributes: {
        href: "https://example.test/auth?code=123",
        value: "secret",
      },
      text: "Submit password",
      accessibleName: "Password Input",
      locators: [
        {
          kind: "css",
          expression: "#user-password",
          score: 1,
          reasons: ["valid id"],
        },
      ] as any,
    } as any,
    metadata: {
      value: "super-secret-password",
      key: "a",
      code: "KeyA",
      fromUrl: "https://example.test/from?key=val",
      toUrl: "https://example.test/to?key=val",
    },
    screenshot: { status: "disabled" },
  };

  const sanitized = import("../../src/domain/privacy-policy.ts").then(
    ({ sanitizeInteractionRecord }) => {
      const res = sanitizeInteractionRecord(record, "safe");
      assert.equal(res.page.url, "https://example.test/page?token=[REDACTED]");
      assert.equal(res.metadata?.value, undefined);
      assert.equal(res.metadata?.valueRedacted, true);
      assert.equal(res.metadata?.key, "[REDACTED:key]");
      assert.equal(
        res.element.attributes.href,
        "https://example.test/auth?code=[REDACTED]"
      );

      // 快捷键应当保留 key 字符
      const shortcutRecord = {
        ...record,
        metadata: {
          ...record.metadata,
          key: "r",
          metaKey: true,
          isShortcut: true,
          shortcut: "Cmd+R",
        },
      };
      const resShortcut = sanitizeInteractionRecord(shortcutRecord, "safe");
      assert.equal(resShortcut.metadata?.key, "r");
      assert.equal(resShortcut.metadata?.shortcut, "Cmd+R");
    }
  );
  return sanitized;
});

test("sanitizeInteractionRecord preserves regular user inputs in safe mode and redacts in strict mode", async () => {
  const { sanitizeInteractionRecord } =
    await import("../../src/domain/privacy-policy.ts");
  const normalRecord: Parameters<typeof sanitizeInteractionRecord>[0] = {
    id: "int-normal",
    sessionId: "sess-1",
    kind: "input",
    status: "confirmed",
    createdAt: Date.now(),
    page: {
      url: "https://example.test/search",
      title: "Search Page",
      frameId: 0,
    },
    input: { pointerType: "keyboard", button: 0, isTrusted: true },
    coordinates: {
      clientX: 0,
      clientY: 0,
      pageX: 0,
      pageY: 0,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      viewport: { width: 1920, height: 1080 },
    },
    element: {
      tagName: "input",
      id: "search-box",
      classNames: ["form-input"],
      attributes: {
        type: "text",
        name: "keyword",
        value: "iPhone 16 Pro",
      },
      text: "iPhone 16 Pro",
      accessibleName: "Search",
      locators: [
        { kind: "css", expression: "#search-box", score: 1, reasons: ["id"] },
      ] as any,
    } as any,
    metadata: {
      value: "iPhone 16 Pro",
      key: "o",
      code: "KeyO",
    },
    screenshot: { status: "disabled" },
  };

  // 1. safe 模式：常规输入保留明文
  const safeRes = sanitizeInteractionRecord(normalRecord, "safe");
  assert.equal(safeRes.metadata?.value, "iPhone 16 Pro");
  assert.equal(safeRes.metadata?.valueRedacted, undefined);
  assert.equal(safeRes.metadata?.key, "o");
  assert.equal(safeRes.element.attributes.value, "iPhone 16 Pro");

  // 2. strict 模式：全部脱敏
  const strictRes = sanitizeInteractionRecord(normalRecord, "strict");
  assert.equal(strictRes.metadata?.value, undefined);
  assert.equal(strictRes.metadata?.valueRedacted, true);
  assert.equal(strictRes.metadata?.key, "[REDACTED:key]");
  assert.equal(strictRes.element.attributes.value, "[REDACTED]");

  // 3. safe 模式下若常规输入包含敏感卡号/JWT，依然触发内容级脱敏
  const sensitiveContentRecord = {
    ...normalRecord,
    metadata: {
      ...normalRecord.metadata,
      value: "4111 1111 1111 1111",
    },
  };
  const safeSensitiveRes = sanitizeInteractionRecord(
    sensitiveContentRecord,
    "safe"
  );
  assert.equal(safeSensitiveRes.metadata?.value, undefined);
  assert.equal(safeSensitiveRes.metadata?.valueRedacted, true);
});

test("sanitizeConsoleEntry and stackTrace redacts urls and stack traces", async () => {
  const { sanitizeConsoleEntry } =
    await import("../../src/domain/privacy-policy.ts");
  const entry = {
    id: "con-1",
    sessionId: "sess-1",
    timestamp: Date.now(),
    level: "error",
    text: "Uncaught Error: secret at user@example.test",
    source: "https://example.test/app.js?token=secret",
    category: "js",
    context: "window",
    stackTrace: [
      {
        functionName: "doSecretWork",
        url: "https://example.test/worker.js?key=123",
        lineNumber: 10,
        columnNumber: 5,
      },
    ],
    args: [{ type: "string", description: "token=abc12345" }],
  } as unknown as Parameters<typeof sanitizeConsoleEntry>[0];

  const sanitized = sanitizeConsoleEntry(entry, "safe");
  assert.equal(
    sanitized.source,
    "https://example.test/app.js?token=[REDACTED]"
  );
  assert.equal(
    sanitized.stackTrace?.[0].url,
    "https://example.test/worker.js?key=[REDACTED]"
  );
  assert.match(sanitized.text, /REDACTED/);

  const rawEntry = sanitizeConsoleEntry(entry, "raw");
  assert.equal(rawEntry, entry);
});

test("sanitizeDomSnapshot and sanitizeIssueScene redacts targets and narratives", async () => {
  const { sanitizeDomSnapshot, sanitizeIssueScene } =
    await import("../../src/domain/privacy-policy.ts");
  const snapshot = {
    capturedAtEpochMs: Date.now(),
    element: {
      tagName: "div",
      classNames: ["secret-box"],
      attributes: {},
      locators: [],
    },
    sanitizedHtml: "<div>user@example.test</div>",
    ancestors: [{ tagName: "body", classNames: ["container"] }],
    computedStyle: { color: "red" },
  } as unknown as Parameters<typeof sanitizeDomSnapshot>[0];

  const sanitizedSnap = sanitizeDomSnapshot(snapshot, "safe");
  assert.match(sanitizedSnap.sanitizedHtml ?? "", /REDACTED/);

  const scene = {
    id: "scene-1",
    sessionId: "sess-1",
    status: "complete",
    createdAtEpochMs: Date.now(),
    page: {
      url: "https://example.test/path?secret=1",
      title: "Secret Page",
      frameId: 0,
    },
    target: snapshot,
    screenshot: { cleanAssetId: "clean-1", annotatedAssetId: "annotated-1" },
    annotation: { x: 10, y: 20, width: 30, height: 40, label: "Secret area" },
    narrative: {
      actual: "Got user@example.test error",
      expected: {
        text: "Normal flow user@example.test",
        tags: ["crash", "token=abc"],
        confidence: "explicit",
      },
      note: "See token=abc",
    },
    issues: [
      {
        code: "ERR",
        message: "Failed user@example.test",
        source: "issue-scene",
        recoverable: true,
        occurredAt: Date.now(),
      },
    ],
  } as unknown as Parameters<typeof sanitizeIssueScene>[0];

  const sanitizedScene = sanitizeIssueScene(scene, "safe");
  assert.equal(
    sanitizedScene.page.url,
    "https://example.test/path?secret=[REDACTED]"
  );
  assert.match(sanitizedScene.narrative?.actual ?? "", /REDACTED/);
  // 期望陈述按结构化形态脱敏：text/tags 逐项走 sanitizeText，confidence 语义保留
  assert.match(sanitizedScene.narrative?.expected?.text ?? "", /REDACTED/);
  const sanitizedTags = sanitizedScene.narrative?.expected?.tags ?? [];
  assert.ok(sanitizedTags.includes("crash"));
  assert.ok(sanitizedTags.some((tag) => tag.includes("REDACTED")));
  assert.equal(sanitizedScene.narrative?.expected?.confidence, "explicit");
});

test("sanitizeExpectedStatement migrates legacy string expected instead of dropping it", async () => {
  const { sanitizeExpectedStatement } =
    await import("../../src/domain/privacy-policy.ts");

  // 旧版 string 形态：脱敏后保留文本，且保守标记 confidence 为 missing
  const fromString = sanitizeExpectedStatement(
    "页面应显示成功提示 user@example.test",
    "safe"
  );
  assert.ok(fromString);
  assert.match(fromString.text, /页面应显示成功提示/);
  assert.match(fromString.text, /REDACTED/);
  assert.equal(fromString.confidence, "missing");
  assert.equal(fromString.tags, undefined);

  // 结构化形态不受影响
  const fromObject = sanitizeExpectedStatement(
    { text: "正常流程", tags: ["crash"], confidence: "explicit" },
    "safe"
  );
  assert.deepEqual(fromObject, {
    text: "正常流程",
    tags: ["crash"],
    confidence: "explicit",
  });

  // 空字符串 / undefined 仍视为缺失
  assert.equal(sanitizeExpectedStatement("   ", "safe"), undefined);
  assert.equal(sanitizeExpectedStatement(undefined, "safe"), undefined);
});

test("safe mode preserves nested JSON structure while redacting nested.secret", () => {
  const result = sanitizeResponseBody({
    body: JSON.stringify({
      nested: {
        secret: "secret-value",
        keep: "safe-value",
      },
    }),
    mimeType: "application/json",
    base64Encoded: false,
    mode: "safe",
  });

  assert.equal(result.bodyStatus, "captured");
  const parsed = JSON.parse(result.body ?? "{}");
  assert.equal(parsed.nested.secret, "[REDACTED:secret]");
  assert.equal(parsed.nested.keep, "safe-value");
});

test("raw mode preserves JSON response body without redaction", () => {
  const input = {
    nested: {
      secret: "secret-value",
      keep: "safe-value",
    },
  };
  const result = sanitizeResponseBody({
    body: JSON.stringify(input),
    mimeType: "application/json",
    base64Encoded: false,
    mode: "raw",
  });

  assert.equal(result.bodyStatus, "captured");
  assert.deepEqual(JSON.parse(result.body ?? "{}"), input);
});

test("safe mode redacts sensitive headers while raw mode preserves them", () => {
  const headers = {
    Authorization: "Bearer secret-token",
    "X-Api-Key": "my-api-key",
    "Content-Type": "application/json",
  };

  const safeHeaders = sanitizeHeaders(headers, "safe");
  assert.equal(safeHeaders?.["Authorization"], "[REDACTED:Authorization]");
  assert.equal(safeHeaders?.["X-Api-Key"], "[REDACTED:X-Api-Key]");
  assert.equal(safeHeaders?.["Content-Type"], "application/json");

  const rawHeaders = sanitizeHeaders(headers, "raw");
  assert.deepEqual(rawHeaders, headers);
});

test("password interactions never retain plaintext password in safe or raw mode", async () => {
  const { sanitizeInteractionRecord } =
    await import("../../src/domain/privacy-policy.ts");
  const baseRecord: Parameters<typeof sanitizeInteractionRecord>[0] = {
    id: "int-pwd-1",
    sessionId: "sess-1",
    kind: "input",
    status: "confirmed",
    createdAt: Date.now(),
    page: { url: "https://example.test/login", title: "Login", frameId: 0 },
    input: { pointerType: "mouse", button: 0, isTrusted: true },
    coordinates: {
      clientX: 10,
      clientY: 20,
      pageX: 10,
      pageY: 20,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      viewport: { width: 1920, height: 1080 },
    },
    element: {
      tagName: "input",
      id: "password",
      classNames: ["form-control"],
      attributes: { type: "password", name: "password" },
      text: "",
      accessibleName: "Password",
      locators: [],
    } as any,
    metadata: {
      value: "my-secret-password-123",
      inputType: "password",
    },
    screenshot: { status: "disabled" },
  };

  const safeRes = sanitizeInteractionRecord(baseRecord, "safe");
  assert.equal(safeRes.metadata?.value, undefined);
  assert.equal(safeRes.metadata?.valueRedacted, true);
  assert.equal(safeRes.element.text, "[REDACTED]");

  // Test uppercase / lowercase tagName normalization
  const uppercaseRecord = {
    ...baseRecord,
    element: { ...baseRecord.element, tagName: "INPUT" },
  };
  const upperRes = sanitizeInteractionRecord(uppercaseRecord, "safe");
  assert.equal(upperRes.element.text, "[REDACTED]");
  assert.equal(upperRes.metadata?.value, undefined);
});

test("raw mode retains normal input value but omits password plaintext in interaction metadata", async () => {
  const { sanitizeInteractionRecord } =
    await import("../../src/domain/privacy-policy.ts");
  const normalInput: Parameters<typeof sanitizeInteractionRecord>[0] = {
    id: "int-email-1",
    sessionId: "sess-1",
    kind: "input",
    status: "confirmed",
    createdAt: Date.now(),
    page: { url: "https://example.test/login", title: "Login", frameId: 0 },
    input: { pointerType: "mouse", button: 0, isTrusted: true },
    coordinates: {
      clientX: 10,
      clientY: 20,
      pageX: 10,
      pageY: 20,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      viewport: { width: 1920, height: 1080 },
    },
    element: {
      tagName: "input",
      id: "email",
      classNames: [],
      attributes: { type: "email" },
      locators: [],
    } as any,
    metadata: {
      value: "user@example.test",
    },
    screenshot: { status: "disabled" },
  };

  const rawRes = sanitizeInteractionRecord(normalInput, "raw");
  assert.equal(rawRes.metadata?.value, "user@example.test");

  const passwordInput: Parameters<typeof sanitizeInteractionRecord>[0] = {
    id: "int-password-1",
    sessionId: "sess-1",
    kind: "input",
    status: "confirmed",
    createdAt: Date.now(),
    page: { url: "https://example.test/login", title: "Login", frameId: 0 },
    input: { pointerType: "mouse", button: 0, isTrusted: true },
    coordinates: {
      clientX: 10,
      clientY: 20,
      pageX: 10,
      pageY: 20,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      viewport: { width: 1920, height: 1080 },
    },
    element: {
      tagName: "input",
      id: "password",
      classNames: [],
      attributes: { type: "password", value: "secret-password" },
      text: "secret-password",
      locators: [],
    } as any,
    metadata: {
      value: "secret-password",
      inputType: "password",
    },
    screenshot: { status: "disabled" },
  };

  const rawPasswordRes = sanitizeInteractionRecord(passwordInput, "raw");
  assert.equal(rawPasswordRes.metadata?.value, undefined);
  assert.equal(rawPasswordRes.metadata?.valueRedacted, true);
  assert.equal(rawPasswordRes.element.text, "[REDACTED]");
  assert.equal(rawPasswordRes.element.attributes.value, "[REDACTED]");
});

test("captureFullResponseBody === true preserves >2MB responses without truncation", () => {
  const threeMbText = "a".repeat(3 * 1024 * 1024);
  const result = sanitizeResponseBody({
    body: threeMbText,
    mimeType: "text/plain",
    base64Encoded: false,
    mode: "safe",
    maxBytes: 2 * 1024 * 1024,
    captureFullResponseBody: true,
  });

  assert.equal(result.truncated, false);
  assert.equal(result.bodyStatus, "captured");
  assert.equal(result.capturedByteLength, 3 * 1024 * 1024);
  assert.equal(result.body?.length, 3 * 1024 * 1024);
  assert.equal(result.body?.endsWith("[TRUNCATED]"), false);
});

test("captureFullResponseBody === true in safe mode preserves JSON fields >8KB while redacting sensitive keys", () => {
  const longField = "x".repeat(16 * 1024);
  const inputJson = {
    token: "my-secret-token",
    description: longField,
    nested: {
      password: "nested-secret",
      data: "y".repeat(12 * 1024),
    },
  };

  const result = sanitizeResponseBody({
    body: JSON.stringify(inputJson),
    mimeType: "application/json",
    base64Encoded: false,
    mode: "safe",
    maxBytes: 2 * 1024 * 1024,
    captureFullResponseBody: true,
  });

  assert.equal(result.truncated, false);
  assert.equal(result.bodyStatus, "captured");
  assert.equal(result.body?.endsWith("[TRUNCATED]"), false);

  const parsed = JSON.parse(result.body ?? "{}");
  assert.equal(parsed.token, "[REDACTED:token]");
  assert.equal(parsed.nested.password, "[REDACTED:password]");
  assert.equal(parsed.description, longField);
  assert.equal(parsed.nested.data, "y".repeat(12 * 1024));
});

test("captureFullResponseBody === false preserves default 2MB body truncation and 8KB field truncation", () => {
  const longField = "x".repeat(16 * 1024);
  const inputJson = {
    token: "my-secret-token",
    description: longField,
  };

  const fieldTruncatedResult = sanitizeResponseBody({
    body: JSON.stringify(inputJson),
    mimeType: "application/json",
    base64Encoded: false,
    mode: "safe",
    maxBytes: 2 * 1024 * 1024,
    captureFullResponseBody: false,
  });

  const parsed = JSON.parse(fieldTruncatedResult.body ?? "{}");
  assert.equal(parsed.token, "[REDACTED:token]");
  assert.match(parsed.description, /\[TRUNCATED\]$/);
  assert.equal(parsed.description.startsWith("x".repeat(8192)), true);
  assert.equal(fieldTruncatedResult.truncated, true);

  const threeMbText = "a".repeat(3 * 1024 * 1024);
  const bodyTruncatedResult = sanitizeResponseBody({
    body: threeMbText,
    mimeType: "text/plain",
    base64Encoded: false,
    mode: "safe",
    maxBytes: 2 * 1024 * 1024,
    captureFullResponseBody: false,
  });

  assert.equal(bodyTruncatedResult.truncated, true);
  assert.equal(bodyTruncatedResult.capturedByteLength, 2 * 1024 * 1024);
  assert.match(bodyTruncatedResult.body ?? "", /\[TRUNCATED\]$/);

  // Body naturally containing [TRUNCATED] without exceeding limits must NOT be marked truncated
  const legitimateTruncatedMarkerJson = sanitizeResponseBody({
    body: JSON.stringify({ message: "Task log ends here\n[TRUNCATED]" }),
    mimeType: "application/json",
    base64Encoded: false,
    mode: "safe",
    maxBytes: 2 * 1024 * 1024,
    captureFullResponseBody: false,
  });
  assert.equal(legitimateTruncatedMarkerJson.truncated, false);
});

test("captureFullResponseBody === true in raw mode preserves >2MB body and base64 without truncation", () => {
  const threeMbText = "b".repeat(3 * 1024 * 1024);
  const textResult = sanitizeResponseBody({
    body: threeMbText,
    mimeType: "text/plain",
    base64Encoded: false,
    mode: "raw",
    maxBytes: 2 * 1024 * 1024,
    captureFullResponseBody: true,
  });
  assert.equal(textResult.truncated, false);
  assert.equal(textResult.body, threeMbText);

  // Large base64 body (approx 3MB)
  const rawBase64 = Buffer.from("c".repeat(3 * 1024 * 1024)).toString("base64");
  const b64Result = sanitizeResponseBody({
    body: rawBase64,
    mimeType: "application/octet-stream",
    base64Encoded: true,
    mode: "raw",
    maxBytes: 2 * 1024 * 1024,
    captureFullResponseBody: true,
  });
  assert.equal(b64Result.truncated, false);
  assert.equal(b64Result.body, rawBase64);
  assert.equal(b64Result.capturedByteLength, 3 * 1024 * 1024);
});

test("sanitizeResponseBody handles extreme 50MB payload safely in Standard mode without OOM", () => {
  // 50MB text payload
  const fiftyMbChunk = "x".repeat(50 * 1024 * 1024);
  const t0 = performance.now();
  const res = sanitizeResponseBody({
    body: fiftyMbChunk,
    mimeType: "text/plain",
    base64Encoded: false,
    mode: "safe",
    maxBytes: 2 * 1024 * 1024,
    captureFullResponseBody: false,
  });
  const duration = performance.now() - t0;
  assert.equal(res.truncated, true);
  assert.equal(res.capturedByteLength, 2 * 1024 * 1024);
  assert.equal(res.originalByteLength, 50 * 1024 * 1024);
  assert.ok(res.body?.endsWith("[TRUNCATED]"));
  // Execution time should be fast (sub-second)
  assert.ok(duration < 2_000, `Expected duration < 2000ms, got ${duration}ms`);
});

test("sanitizeResponseBody handles 50MB single JSON field by capping at 8192 chars without blowing up heap", () => {
  const inputJson = {
    token: "top-secret-token",
    data: "k".repeat(50 * 1024 * 1024),
  };
  const jsonStr = JSON.stringify(inputJson);
  const t0 = performance.now();
  const res = sanitizeResponseBody({
    body: jsonStr,
    mimeType: "application/json",
    base64Encoded: false,
    mode: "safe",
    maxBytes: 2 * 1024 * 1024,
    captureFullResponseBody: false,
  });
  const duration = performance.now() - t0;
  assert.equal(res.truncated, true);
  const parsed = JSON.parse(res.body ?? "{}");
  assert.equal(parsed.token, "[REDACTED:token]");
  assert.equal(parsed.data.slice(0, 8192), "k".repeat(8192));
  assert.ok(parsed.data.endsWith("[TRUNCATED]"));
  assert.ok(duration < 3_000, `Expected duration < 3000ms, got ${duration}ms`);
});

test("sanitizeUrl preserves valueless webpack cache query parameters in safe mode while redacting sensitive ones", () => {
  assert.equal(
    sanitizeUrl(
      "https://devtest3.buildingqm.com/public/zims/prods/finder/chunk/index-page-vue.page.js?ec3742fe0948065be171",
      "safe"
    ),
    "https://devtest3.buildingqm.com/public/zims/prods/finder/chunk/index-page-vue.page.js?ec3742fe0948065be171"
  );
  assert.equal(
    sanitizeUrl(
      "https://devtest3.buildingqm.com/public/zims/portals/chunk/vendors.js?022968cd7f4db2463db2&022968cd7f4db2463db2",
      "safe"
    ),
    "https://devtest3.buildingqm.com/public/zims/portals/chunk/vendors.js?022968cd7f4db2463db2&022968cd7f4db2463db2"
  );
  assert.equal(
    sanitizeUrl("https://example.test/chunk.js?ec3742fe0948065be171", "strict"),
    "https://example.test/chunk.js?ec3742fe0948065be171=[REDACTED]"
  );
  assert.equal(
    sanitizeUrl("https://example.test/auth?token", "safe"),
    "https://example.test/auth?token=[REDACTED]"
  );
});

test("sanitizeText preserves stack frame :line:col suffixes and closing parens without merging them into query params", () => {
  const stackText = [
    "TypeError: e.subjectKey is not a function",
    "    at https://devtest3.buildingqm.com/public/zims/prods/finder/chunk/index-page-vue.page.js?ec3742fe0948065be171:2:747410",
    "    at Proxy.<anonymous> (https://devtest3.buildingqm.com/public/zims/portals/chunk/vendors.js?022968cd7f4db2463db2&022968cd7f4db2:2:443204)",
    "    at https://example.test/api.js?token=my-secret&v=1:10:5",
    "    at http://localhost:5173",
  ].join("\n");

  const sanitized = sanitizeText(stackText, "safe");
  assert.ok(
    sanitized.includes(
      "at https://devtest3.buildingqm.com/public/zims/prods/finder/chunk/index-page-vue.page.js?ec3742fe0948065be171:2:747410"
    )
  );
  assert.ok(
    sanitized.includes(
      "at Proxy.<anonymous> (https://devtest3.buildingqm.com/public/zims/portals/chunk/vendors.js?022968cd7f4db2463db2&022968cd7f4db2:2:443204)"
    )
  );
  assert.ok(
    sanitized.includes(
      "at https://example.test/api.js?token=[REDACTED]&v=1:10:5"
    )
  );
  assert.ok(sanitized.includes("at http://localhost:5173/"));
  assert.doesNotMatch(sanitized, /%3A2%3A|my-secret/);
});

test("sanitizeResponseBody JSON fast path skips JSON.parse for clean large lists while preserving content", () => {
  const cleanPayload = JSON.stringify({
    statusCode: 200,
    ok: true,
    items: Array.from({ length: 2_000 }, (_, i) => ({
      id: i + 1,
      title: `Item #${i + 1}`,
      category: "electronics",
      inStock: i % 2 === 0,
    })),
  });

  const parseSpy = mock.method(JSON, "parse");
  try {
    const result = sanitizeResponseBody({
      body: cleanPayload,
      mimeType: "application/json",
      base64Encoded: false,
      mode: "safe",
      maxBytes: 2 * 1024 * 1024,
    });
    assert.equal(parseSpy.mock.callCount(), 0);
    assert.equal(result.bodyStatus, "captured");
    assert.equal(result.truncated, false);
    assert.equal(result.body, cleanPayload);
  } finally {
    parseSpy.mock.restore();
  }
});

test("sanitizeResponseBody JSON fast path falls back to deep sanitization for sensitive keys, values, unicode escapes, and depth limits", () => {
  // 1. 敏感键名（含精确复合键 code 与下划线分隔键 api_key）
  const withCodeAndApiKey = sanitizeResponseBody({
    body: JSON.stringify({ code: "otp-9988", api_key: "sk-123", name: "ok" }),
    mimeType: "application/json",
    base64Encoded: false,
    mode: "safe",
  });
  assert.deepEqual(JSON.parse(withCodeAndApiKey.body ?? "{}"), {
    code: "[REDACTED:code]",
    api_key: "[REDACTED:api_key]",
    name: "ok",
  });

  // 2. Unicode 转义绕过敏感键名（\u0070assword -> password）
  const withUnicodeKey = sanitizeResponseBody({
    body: '{"\\u0070assword":"hunter2","safe":"ok"}',
    mimeType: "application/json",
    base64Encoded: false,
    mode: "safe",
  });
  assert.deepEqual(JSON.parse(withUnicodeKey.body ?? "{}"), {
    password: "[REDACTED:password]",
    safe: "ok",
  });

  // 3. JSON 转义斜杠 URL（https:\/\/）与内联敏感值
  const withEscapedUrl = sanitizeResponseBody({
    body: '{"link":"https:\\/\\/example.test\\/cb?token=secret-1&v=2","note":"user@example.test"}',
    mimeType: "application/json",
    base64Encoded: false,
    mode: "safe",
  });
  const parsedUrl = JSON.parse(withEscapedUrl.body ?? "{}");
  assert.equal(parsedUrl.link, "https://example.test/cb?token=[REDACTED]&v=2");
  assert.equal(parsedUrl.note, "[REDACTED:email]");

  // 4. 超过 30 层深度的嵌套对象触发 depth-limit 保护
  let deep: Record<string, unknown> = { leaf: "ok" };
  for (let i = 0; i < 34; i += 1) deep = { child: deep };
  const deepRes = sanitizeResponseBody({
    body: JSON.stringify(deep),
    mimeType: "application/json",
    base64Encoded: false,
    mode: "safe",
  });
  assert.match(deepRes.body ?? "", /\[REDACTED:depth-limit\]/);
});

test("sanitizeText bounds unclosed -----BEGIN payloads to safeWindow and redacts PEM crossing safeWindow boundary", () => {
  // 1. 50MB 未闭合 -----BEGIN 不能绕过 safeWindow 导致全量扫描退化
  const unclosedHuge = `prefix -----BEGIN PRIVATE KEY-----\n${"A".repeat(20 * 1024 * 1024)}`;
  const t0 = performance.now();
  const unclosedRes = sanitizeText(unclosedHuge, "safe", 4_096);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 500, `Expected fast bounded scan, got ${elapsed}ms`);
  assert.match(unclosedRes, /\[REDACTED:pem\]/);
  assert.match(unclosedRes, /\[TRUNCATED\]$/);
  assert.doesNotMatch(unclosedRes, /AAAAA{20}/);

  // 2. 跨 safeWindow 边界但在 64KB 延伸窗内闭合的合法 PEM 块仍被完整脱敏
  const crossing = `${"x".repeat(40_000)}-----BEGIN PRIVATE KEY-----\n${"B".repeat(2_000)}\n-----END PRIVATE KEY-----tail${"z".repeat(10_000)}`;
  const crossingRes = sanitizeText(crossing, "safe", 4_096);
  assert.doesNotMatch(crossingRes, /BEGIN PRIVATE KEY|BBBBBB/);
  assert.match(crossingRes, /\[TRUNCATED\]$/);
});

test("sanitizeText handles long trailing paren sequences in URLs in linear time", () => {
  const raw = `see (https://example.test/path?token=secret&v=1${")".repeat(4_000)}`;
  const t0 = performance.now();
  const sanitized = sanitizeText(raw, "safe", 8_192);
  const elapsed = performance.now() - t0;
  assert.ok(
    elapsed < 500,
    `Expected linear suffix stripping, got ${elapsed}ms`
  );
  assert.ok(
    sanitized.startsWith("see (https://example.test/path?token=[REDACTED]&v=1)")
  );
  assert.ok(sanitized.endsWith(")".repeat(4_000)));
  assert.doesNotMatch(sanitized, /secret/);
});

test("sanitizeDomSnapshot redacts password inputs in raw and safe modes without shell overhead", () => {
  const pwdSnapshot = {
    capturedAtEpochMs: Date.now(),
    element: {
      tagName: "input",
      id: "login-pwd",
      classNames: ["field"],
      attributes: { type: "password", value: "s3cr3t" },
      text: "s3cr3t",
      accessibleName: "Password",
      boundingBox: { x: 0, y: 0, width: 100, height: 30 },
      locators: [],
    },
    ancestors: [],
    state: {},
    computedStyle: {},
  } as Parameters<typeof sanitizeDomSnapshot>[0];

  const rawSanitized = sanitizeDomSnapshot(pwdSnapshot, "raw");
  assert.equal(rawSanitized.element.attributes.value, "[REDACTED]");
  assert.equal(rawSanitized.element.text, "[REDACTED]");
  assert.equal(rawSanitized.element.accessibleName, "[REDACTED]");

  const safeSanitized = sanitizeDomSnapshot(pwdSnapshot, "safe");
  assert.equal(safeSanitized.element.attributes.value, "[REDACTED]");
  assert.equal(safeSanitized.element.text, "[REDACTED]");
});
