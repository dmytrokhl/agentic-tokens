import assert from "node:assert/strict";
import { test } from "node:test";
import { apiResponse, fetchAccessToken, fetchConfig, selectDemoProfile } from "../src/api.ts";

test("EU card capture, token acquisition, enrollment and configuration use the selected profile", async (t) => {
  t.after(() => selectDemoProfile("default"));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push([url, options.headers["X-Demo-Profile"] ?? "default"]);
    return Response.json(url.endsWith("/token") ? { access_token: "synthetic-token" } : { vaultId: "synthetic-vault" });
  });
  selectDemoProfile("eu");
  assert.equal((await fetchConfig()).euProfile, true);
  await fetchAccessToken();
  await apiResponse("POST", "/cards/eu-card/agentic-tokens", {});
  selectDemoProfile("default");
  assert.equal((await fetchConfig()).euProfile, false);
  await fetchAccessToken();
  assert.deepEqual(calls, [["/api/config", "eu"], ["/api/token", "eu"], ["/api/cards/eu-card/agentic-tokens", "eu"],
    ["/api/config", "default"], ["/api/token", "default"]]);
});

test("an in-flight configuration keeps its original profile when the user changes cards", async (t) => {
  t.after(() => selectDemoProfile("default"));
  let release;
  t.mock.method(globalThis, "fetch", () => new Promise((resolve) => { release = resolve; }));
  selectDemoProfile("eu");
  const pending = fetchConfig();
  selectDemoProfile("default");
  release(Response.json({ vaultId: "eu-vault" }));
  assert.equal((await pending).euProfile, true);
});
