import assert from "node:assert/strict";
import { json, jsonBody, SECURITY_HEADERS, validateRequest } from "../src/server/security.ts";

const config = { host: "127.0.0.1", port: 4310 };
const request = (options: RequestInit = {}) =>
  new Request("http://127.0.0.1:4310/api/threads", options);

Deno.test("loopback requests accepted; hostile Host, Origin, and cross-site fetches rejected", () => {
  validateRequest(request(), config);
  validateRequest(
    request({ headers: { host: "localhost:4310", origin: "http://localhost:4310" } }),
    config,
  );
  assert.throws(
    () => validateRequest(request({ headers: { host: "attacker.test:4310" } }), config),
    /local/,
  );
  assert.throws(
    () => validateRequest(request({ headers: { origin: "https://attacker.test" } }), config),
    /Cross-origin/,
  );
  assert.throws(
    () => validateRequest(request({ headers: { origin: "http://127.0.0.1:4311" } }), config),
    /Cross-origin/,
  );
  assert.throws(
    () => validateRequest(request({ headers: { "sec-fetch-site": "cross-site" } }), config),
    /Cross-site/,
  );
  assert.throws(
    () => validateRequest(request({ headers: { host: "127.0.0.1.attacker.test:4310" } }), config),
    /local/,
  );
  validateRequest(request({ headers: { origin: "http://127.0.0.1:4311" } }), config, true);
});

Deno.test("mutating requests require JSON and unsupported methods stay unavailable", () => {
  assert.throws(
    () => validateRequest(request({ method: "POST", body: "{}" }), config),
    /application\/json/,
  );
  assert.throws(
    () =>
      validateRequest(
        request({ method: "POST", headers: { "content-type": "application/jsonl" } }),
        config,
      ),
    /application\/json/,
  );
  assert.throws(() => validateRequest(request({ method: "DELETE" }), config), /Method not allowed/);
  validateRequest(
    request({
      method: "PATCH",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: "{}",
    }),
    config,
  );
});

Deno.test("JSON body parser rejects malformed, scalar, array, and oversized payloads", async () => {
  assert.deepEqual(await jsonBody(request({ method: "POST", body: '{"text":"café λ"}' })), {
    text: "café λ",
  });
  for (const body of ["[1]", "null", '"hello"', "1", "{bad"]) {
    await assert.rejects(jsonBody(request({ method: "POST", body })), /Invalid JSON object/);
  }
  await assert.rejects(
    jsonBody(request({ method: "POST", headers: { "content-length": "1048577" }, body: "{}" })),
    /too large/,
  );
  await assert.rejects(
    jsonBody(request({ method: "POST", body: JSON.stringify({ text: "a".repeat(1048577) }) })),
    /too large/,
  );
});

Deno.test("API responses prevent caching, framing, and content-type guessing", () => {
  const response = json({ ok: true });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.match(SECURITY_HEADERS["Content-Security-Policy"], /frame-ancestors 'none'/);
  assert.match(SECURITY_HEADERS["Content-Security-Policy"], /connect-src 'self'/);
});
