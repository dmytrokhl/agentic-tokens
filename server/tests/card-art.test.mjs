import assert from "node:assert/strict";
import { test } from "node:test";
import { getCardArt, installCardArtRoutes } from "../card-art.js";

test("artwork proxy validates identifiers and preserves the canonical GET response", async () => {
  const calls = [];
  const result = { status: 200, data: { data: { type: "card_art" } } };
  assert.equal(await getCardArt("a".repeat(32), (...args) => { calls.push(args); return result; }, "https://api.invalid"), result);
  assert.deepEqual(calls, [["https://api.invalid", "GET", `/agentic-tokens/card-art/${"a".repeat(32)}`]]);
  for (const guid of [null, ["valid"], "", "../private", "https://evil.test", "a".repeat(33)]) {
    assert.equal((await getCardArt(guid, () => assert.fail("Unexpected upstream call"), "https://api.invalid")).status, 400);
  }
});

test("Express artwork failure remains independent and exposes a fixed message", async () => {
  let handler;
  installCardArtRoutes({ get(path, fn) { assert.equal(path, "/api/card-art"); handler = fn; } }, {
    apiUrl: "https://api.invalid", callVgs: async () => { throw new Error("private-secret"); },
  });
  const output = {};
  await handler({ query: { guid: "valid" } }, { set(key, value) { output[key] = value; },
    status(value) { output.status = value; return this; }, json(value) { output.data = value; } });
  assert.equal(output.status, 502);
  assert.equal(output["Cache-Control"], "private, no-store");
  assert.equal(JSON.stringify(output).includes("private-secret"), false);
});

test("hosted artwork handler rejects mutations and repeated identifiers", async () => {
  const { default: hosted } = await import("../../netlify/functions/card-art.js");
  assert.equal((await hosted(new Request("https://demo.invalid/api/card-art", { method: "POST" }))).status, 405);
  assert.equal((await hosted(new Request("https://demo.invalid/api/card-art?guid=a&guid=b"))).status, 400);
});
