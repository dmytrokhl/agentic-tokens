import assert from "node:assert/strict";
import { test } from "node:test";
import { demoEnvironment, withDemoProfile } from "../demo-profile.js";
import { config, getAccessToken, callVgs } from "../vgs.js";

function setup(t) {
  const original = { ...process.env };
  Object.assign(process.env, {
    VGS_CLIENT_ID: "default-client", VGS_CLIENT_SECRET: "default-secret", VGS_VAULT_ID: "default-vault",
    VGS_EU_CLIENT_ID: "eu-client", VGS_EU_CLIENT_SECRET: "eu-secret", VGS_EU_VAULT_ID: "eu-vault",
    VGS_API_URL: "https://default.invalid", VGS_EU_API_URL: "https://eu.invalid",
  });
  t.after(() => { for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); });
}

test("concurrent EU and default requests retain separate vaults, credentials, URLs, and token caches", async (t) => {
  setup(t);
  const authentications = [];
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.body instanceof URLSearchParams) {
      const client = options.body.get("client_id");
      authentications.push(client);
      await new Promise((resolve) => setTimeout(resolve, client === "eu-client" ? 10 : 1));
      return Response.json({ access_token: `${client}-token`, expires_in: 3600 });
    }
    requests.push([url, options.headers.Authorization]);
    return Response.json({});
  });
  await Promise.all(["eu", "default"].map((profile) => withDemoProfile(profile, async () => {
    const vault = config.vaultId;
    await getAccessToken();
    assert.equal(config.vaultId, vault);
    await callVgs(config.apiUrl, "POST", "/cards/test/agentic-tokens", {});
  })));
  assert.deepEqual(authentications.sort(), ["default-client", "eu-client"]);
  assert.deepEqual(requests.sort(), [
    ["https://default.invalid/cards/test/agentic-tokens", "Bearer default-client-token"],
    ["https://eu.invalid/cards/test/agentic-tokens", "Bearer eu-client-token"],
  ]);
  assert.equal(demoEnvironment().VGS_CLIENT_ID, "default-client");
});

test("partial EU credentials and unknown profiles cannot select a different tenant", (t) => {
  setup(t);
  delete process.env.VGS_EU_CLIENT_SECRET;
  assert.throws(() => withDemoProfile("eu", () => assert.fail()), /all three EU credential/);
  assert.throws(() => withDemoProfile("other", () => assert.fail()), /Unknown/);
  assert.equal(withDemoProfile(undefined, () => config.vaultId), "default-vault");
});

test("the validated local simulator keeps its fixture tenant without provider credentials", (t) => {
  const original = { ...process.env };
  t.after(() => { for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); });
  for (const key of Object.keys(process.env)) if (key.startsWith("VGS_") || key.startsWith("NETLIFY_") || key === "AGENTIC_VISA_EU_CALLBACK_URL") delete process.env[key];
  process.env.AGENTIC_MOCK_MODE = "vic-v2-europe";
  assert.equal(withDemoProfile("eu", () => demoEnvironment().VGS_CLIENT_ID), undefined);
});


test("shared sandbox credentials support both flows with distinct API configuration", async (t) => {
  setup(t);
  for (const key of ["VGS_EU_CLIENT_ID", "VGS_EU_CLIENT_SECRET", "VGS_EU_VAULT_ID"]) delete process.env[key];
  const results = await Promise.all(["eu", "default"].map((profile) => withDemoProfile(profile, async () => {
    await Promise.resolve();
    return { vault: config.vaultId, client: demoEnvironment().VGS_CLIENT_ID, api: config.apiUrl };
  })));
  assert.deepEqual(results, [
    { vault: "default-vault", client: "default-client", api: "https://eu.invalid" },
    { vault: "default-vault", client: "default-client", api: "https://default.invalid" },
  ]);
});


test("hosted artwork and device removal use the selected EU credentials and API", async (t) => {
  setup(t);
  const { default: artwork } = await import("../../netlify/functions/card-art.js");
  const { default: removal } = await import("../../netlify/functions/device-bindings.js");
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.body instanceof URLSearchParams) {
      return Response.json({ access_token: `${options.body.get("client_id")}-token`, expires_in: 3600 });
    }
    requests.push([url, options.headers.Authorization]);
    return Response.json({ data: { attributes: { result: "APPROVED" } } });
  });
  for (const profile of ["eu", "default"]) {
    const headers = { "X-Demo-Profile": profile };
    assert.equal((await artwork(new Request("https://demo.invalid/api/card-art?guid=art", { headers }))).status, 200);
    assert.equal((await removal(new Request("https://demo.invalid/api/device-bindings?tokenId=token&deviceId=device",
      { method: "DELETE", headers }))).status, 200);
  }
  assert.deepEqual(requests, [
    ["https://eu.invalid/agentic-tokens/card-art/art", "Bearer eu-client-token"],
    ["https://eu.invalid/agentic-tokens/token/device-bindings/device", "Bearer eu-client-token"],
    ["https://default.invalid/agentic-tokens/card-art/art", "Bearer default-client-token"],
    ["https://default.invalid/agentic-tokens/token/device-bindings/device", "Bearer default-client-token"],
  ]);
});


test("ordinary server logs omit request bodies, response bodies, and OTP identifiers", async (t) => {
  setup(t);
  const logs = [];
  t.mock.method(console, "log", (...values) => logs.push(values.join(" ")));
  t.mock.method(globalThis, "fetch", async (_url, options) => options.body instanceof URLSearchParams
    ? Response.json({ access_token: "private-bearer", expires_in: 3600 })
    : Response.json({ network_token: "private-network-token", cryptogram: { value: "private-cryptogram" } }));
  const result = await callVgs(config.apiUrl, "POST", "/agentic-tokens/token/otp/private-identifier?secret=private-query",
    { otp: "private-otp" });
  assert.equal(result.data.network_token, "private-network-token");
  const output = logs.join("\n");
  for (const secret of ["private-bearer", "private-network-token", "private-cryptogram", "private-identifier", "private-query", "private-otp"]) {
    assert.equal(output.includes(secret), false, secret);
  }
});
