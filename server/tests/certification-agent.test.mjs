import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installCertificationRoutes } from "../certification-agent.js";
import { CERTIFICATION_PURCHASE, CERTIFICATION_PURCHASES } from "../certification-purchase.js";

const appOrigin = "http://localhost:3000";
const config = {
  vaultEnv: "sandbox", vaultId: "test-vault",
  apiUrl: "https://gw-01-sandbox.vgsapi.com", cmpApiUrl: "https://sandbox.vgsapi.com",
};
const env = {
  AGENTIC_CERTIFICATION_ENABLED: "1", AGENTIC_CERTIFICATION_CDP_URL: "http://127.0.0.1:9222", AGENTIC_CERTIFICATION_APP_ORIGIN: appOrigin,
  VGS_CLIENT_ID: "test-client", VGS_CLIENT_SECRET: "test-secret",
  AGENTIC_VISA_EU_CALLBACK_URL: "https://example.test/callback",
};

async function serve(t, options = {}) {
  const app = express();
  app.use(express.json());
  installCertificationRoutes(app, { config, env, mockConfig: null, ...options });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api/certification`;
  return (operation, { headers, body = {}, ...request } = {}) => fetch(`${base}/${operation}`, {
    method: "POST", headers: { Origin: appOrigin, "Content-Type": "application/json", ...headers },
    body: request.method === "GET" ? undefined : JSON.stringify(body), ...request,
  });
}

test("matching sandbox configuration dispatches pay to the runner without claiming approval", async (t) => {
  const calls = [];
  const request = await serve(t, { createRunner: () => ({
    pay: async (body) => {
      calls.push(body);
      return { phase: "blocked", blocker: "unsupported_payment_credential", paymentSubmitted: false };
    },
  }) });
  const body = { credential: { status: "CRYPTOGRAM_UNAVAILABLE" }, transactionReferenceId: "test-reference" };
  const response = await request("pay", { body });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [body]);
  assert.deepEqual(await response.json(), {
    phase: "blocked", blocker: "unsupported_payment_credential", paymentSubmitted: false,
  });
});

test("sandbox payment retains origin, content type, and fetch-site protections", async (t) => {
  let calls = 0;
  const request = await serve(t, { createRunner: () => { calls += 1; throw new Error("Unexpected runner access"); } });
  for (const headers of [
    { Origin: "https://example.test" },
    { Origin: "" },
    { "Content-Type": "text/plain" },
    { "Sec-Fetch-Site": "cross-site" },
  ]) {
    assert.equal((await request("pay", { headers })).status, 403);
    assert.equal((await request("show", { headers })).status, 403);
  }
  assert.equal(calls, 0);
});

test("payment remains disabled without opt-in or matching environments, and in mock mode", async (t) => {
  for (const options of [
    { env: { ...env, AGENTIC_CERTIFICATION_ENABLED: "0" } },
    { env: { ...env, VGS_CLIENT_SECRET: "" } },
    { config: { ...config, apiUrl: "https://gw-01-live.vgsapi.com" } },
    { config: { ...config, cmpApiUrl: "https://vgsapi.com" } },
    { mockConfig: {} },
  ]) {
    let calls = 0;
    const request = await serve(t, { ...options, createRunner: () => { calls += 1; throw new Error("Unexpected runner access"); } });
    assert.equal((await request("pay")).status, 409);
    assert.equal((await request("show")).status, 409);
    assert.equal(calls, 0);
  }
});

test("an in-progress payment blocks concurrent payment dispatch", async (t) => {
  let finish;
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const pending = new Promise((resolve) => { finish = resolve; });
  let calls = 0;
  const request = await serve(t, { createRunner: () => ({ pay: async () => {
    calls += 1;
    entered();
    await pending;
    return { phase: "submitted", paymentSubmitted: true, outcomeVerified: false };
  } }) });
  const first = request("pay");
  await started;
  try {
    assert.equal((await request("pay")).status, 409);
    assert.equal(calls, 1);
  } finally { finish(); }
  assert.equal((await first).status, 200);
});

test("show does not create a runner or start a checkout", async (t) => {
  const request = await serve(t, { createRunner: () => assert.fail("show must not create a runner") });
  const response = await request("show");
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /tab is not open/);
});

test("show preserves a submitted attempt and never dispatches payment", async (t) => {
  const status = { phase: "submitted", paymentSubmitted: true, paymentAttempted: true, outcomeVerified: false };
  let showCalls = 0;
  let closed = false;
  const request = await serve(t, { createRunner: () => ({
    prepare: async () => status,
    status: () => status,
    pay: () => assert.fail("show must not dispatch payment"),
    close: () => assert.fail("show must not close the runner"),
    show: async () => {
      showCalls += 1;
      if (closed) throw Object.assign(new Error("closed"), { code: "CHECKOUT_NOT_OPEN" });
      return status;
    },
  }) });
  await request("prepare");
  const response = await request("show");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), status);
  assert.equal(showCalls, 1);
  closed = true;
  const missing = await request("show");
  assert.equal(missing.status, 409);
  assert.match((await missing.json()).error, /tab is not open/);
  assert.deepEqual(status, { phase: "submitted", paymentSubmitted: true, paymentAttempted: true, outcomeVerified: false });
});


test("runner-owned checkout does not receive user browser connection options", async (t) => {
  let received;
  const request = await serve(t, { createRunner: (options) => {
    received = options;
    return { status: () => ({ phase: "idle" }), prepare: async () => ({ phase: "ready" }) };
  } });
  assert.equal((await request("prepare")).status, 200);
  assert.deepEqual(received, { purchase: CERTIFICATION_PURCHASE });
});

test("invalid demo origins fail during route installation", () => {
  for (const origin of ["https://example.com", "http://localhost:3000/path", "http://localhost:3000/"]) {
    assert.throws(() => installCertificationRoutes(express(), {
      config, mockConfig: null, env: { ...env, AGENTIC_CERTIFICATION_APP_ORIGIN: origin },
    }), /AGENTIC_CERTIFICATION_APP_ORIGIN/);
  }
});


test("checkout readiness returns actionable runner-owned window blockers", async (t) => {
  const body = {};
  const result = { ready: false, blocker: "browser_unavailable", detail: "Could not open checkout window" };
  const request = await serve(t, { createRunner: () => ({ checkBrowser: async (input) => {
    assert.deepEqual(input, body);
    return result;
  } }) });
  const response = await request("browser/check", { body });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { ...result, error: result.detail, code: "BROWSER_NOT_READY" });
});

test("checkout mode ignores obsolete CDP settings", async (t) => {
  const request = await serve(t, { env: { ...env, AGENTIC_CERTIFICATION_CDP_URL: "unused" },
    createRunner: () => ({ checkBrowser: async () => ({ ready: true }) }) });
  assert.equal((await request("browser/check")).status, 200);
});

test("obsolete browser handoff endpoint does not start a runner", async (t) => {
  const request = await serve(t, { createRunner: () => assert.fail("No forced profile handoff") });
  assert.equal((await request("browser/open")).status, 404);
});


test("initial preflight allows card setup without creating or attaching a browser runner", async (t) => {
  const request = await serve(t, { createRunner: () => assert.fail("Card setup must not attach Chrome") });
  const response = await request("preflight");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ready: true });
});

test("initial preflight and checkout browser check remain disabled without configuration", async (t) => {
  const request = await serve(t, { env: { ...env, AGENTIC_CERTIFICATION_ENABLED: "0" },
    createRunner: () => assert.fail("Disabled routes must not create a runner") });
  for (const operation of ["preflight", "browser/check"]) {
    assert.equal((await request(operation)).status, 409);
  }
});

test("certification configuration uses the EUR 300 Fortress Ultimate scenario", async (t) => {
  const request = await serve(t);
  const response = await request("config", { method: "GET" });
  const result = await response.json();
  assert.equal(result.amount, "300.00");
  assert.equal(result.currency, "EUR");
  assert.equal(result.merchantName, "Cleverbridge");
  assert.equal(result.merchantUrl, "https://tapkit-demo.cleverbridge.com/mycontent/1736/fortress_defense.html");
  assert.equal(result.checkoutUrl, "https://tapkit-demo.cleverbridge.com/nbcx/1736/checkout/steps/visa_demo?cart=296507");
  assert.match(result.request, /Fortress Defense Ultimate.*€300/);
});


test("old pending-attempt checks do not block browser readiness, preparation, or payment", async (t) => {
  const calls = [];
  const request = await serve(t, {
    checkPendingAttempt: () => assert.fail("The demo must not check an old payment marker"),
    readPendingAttempt: () => assert.fail("The demo must not read an old payment marker"),
    createRunner: () => ({
      status: () => ({ phase: "idle", paymentAttempted: false }),
      checkBrowser: async () => { calls.push("check"); return { ready: true }; },
      prepare: async () => { calls.push("prepare"); return { phase: "ready" }; },
      pay: async () => { calls.push("pay"); return { phase: "submitted", paymentAttempted: true }; },
    }),
  });
  for (const operation of ["preflight", "browser/check", "prepare", "pay"]) {
    assert.equal((await request(operation)).status, 200);
  }
  assert.deepEqual(calls, ["check", "prepare", "pay"]);
  assert.equal((await request("attempt", { method: "GET" })).status, 404);
  assert.equal((await request("attempt/resolve")).status, 404);
});

test("a new demo checkout gets a fresh runner after a previous submission", async (t) => {
  let creates = 0;
  const request = await serve(t, { createRunner: () => {
    creates += 1;
    let attempted = false;
    return {
      status: () => ({ phase: attempted ? "submitted" : "idle", paymentAttempted: attempted }),
      checkBrowser: async () => ({ ready: true }),
      pay: async () => { attempted = true; return { phase: "submitted", paymentAttempted: true }; },
      close: () => assert.fail("Keep the previous merchant checkout available"),
    };
  } });
  for (let index = 0; index < 2; index += 1) {
    assert.equal((await request("browser/check")).status, 200);
    assert.equal((await request("pay")).status, 200);
  }
  assert.equal(creates, 2);
});

test("live certification permits the local API with live CMP", async (t) => {
  const request = await serve(t, { config: { ...config, vaultEnv: "live",
    apiUrl: "http://localhost:8082", cmpApiUrl: "https://vgsapi.com" },
    createRunner: () => { throw new Error("Readiness must not start checkout"); } });
  assert.equal((await request("preflight")).status, 200);
});


test("combined recorder endpoints enforce origin and session capabilities", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "visa-recording-routes-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const request = await serve(t, { config: { ...config, apiUrl: "http://localhost:8081" },
    env: { ...env, AGENTIC_CERTIFICATION_RECORDING_DIR: directory } });
  const response = await request("recording", { body: { enabled: true } });
  assert.equal(response.status, 200);
  const session = await response.json();
  assert.equal(session.enabled, true);
  assert.equal(session.browser.state, "starting");
  const body = { recordingId: session.recordingId, sequence: 0,
    data: Buffer.from(JSON.stringify({ type: "ready", capabilities: { console: true, exceptions: true } })).toString("base64"), final: true };
  for (const operation of ["events", "heartbeat", "finish"]) {
    assert.equal((await request(`recording/${operation}`, { body, headers: { Origin: "https://foreign.example", "X-Recording-Token": session.transportToken } })).status, 403);
    assert.equal((await request(`recording/${operation}`, { body, headers: { "X-Recording-Token": "wrong" } })).status, 409);
  }
  assert.equal((await request("recording/events", { body, headers: { "X-Recording-Token": session.transportToken } })).status, 200);
  const status = await (await request("recording", { method: "GET" })).json();
  assert.equal(status.enabled, true);
  assert.equal(status.transportToken, undefined);
  assert.equal((await request("recording/finish", { body: { recordingId: session.recordingId }, headers: { "X-Recording-Token": session.transportToken } })).status, 200);
  assert.equal((await request("recording/events", { body, headers: { "X-Recording-Token": session.transportToken } })).status, 409);
});

test("a separate sandbox API port uses the configured sandbox credentials and paired origins", async (t) => {
  const localOrigin = "https://localhost:4204";
  const request = await serve(t, { config: { ...config, apiUrl: "http://127.0.0.1:8084" }, env: { ...env,
    AGENTIC_CERTIFICATION_APP_ORIGIN: localOrigin, AGENTIC_CERTIFICATION_SANDBOX_APP_ORIGIN: localOrigin,
    AGENTIC_CERTIFICATION_LIVE_APP_ORIGIN: "https://localhost:4201" } });
  const response = await request("config", { method: "GET", headers: { Origin: localOrigin } });
  assert.equal(response.status, 200);
  const value = await response.json();
  assert.equal(value.enabled, true);
  assert.equal(value.mode, "sandbox");
  assert.equal(value.servers.find((server) => server.mode === "live").origin, "https://localhost:4201");
});


test("configuration publishes all three approved checkout carts", async (t) => {
  const request = await serve(t);
  const result = await (await request("config", { method: "GET" })).json();
  assert.deepEqual(result.purchases.map(({ amount, checkoutUrl }) => [amount, new URL(checkoutUrl).searchParams.get("cart")]),
    [["25.00", "295360"], ["50.00", "295361"], ["300.00", "296507"]]);
});

test("each selected amount reaches the runner as an approved purchase", async (t) => {
  for (const purchase of CERTIFICATION_PURCHASES) {
    let received;
    const request = await serve(t, { createRunner: (options) => {
      received = options;
      return { status: () => ({ phase: "idle" }), prepare: async () => ({ phase: "ready", amount: purchase.amount }) };
    } });
    assert.equal((await request("prepare", { body: { amount: purchase.amount, checkoutUrl: "https://attacker.invalid" } })).status, 200);
    assert.deepEqual(received, { purchase });
  }
});

test("invalid checkout amounts fail before creating or calling a runner", async (t) => {
  const request = await serve(t, { createRunner: () => assert.fail("Unsupported checkout") });
  for (const amount of ["1.00", "50", 50, null, {}, "300.01"]) {
    for (const operation of ["browser/check", "prepare", "pay"]) {
      assert.equal((await request(operation, { body: { amount } })).status, 400);
    }
  }
});

test("preparation and payment cannot change the checkout selected at browser readiness", async (t) => {
  const calls = [];
  const request = await serve(t, { createRunner: ({ purchase }) => ({
    status: () => ({ phase: "ready", paymentAttempted: false }),
    checkBrowser: async () => ({ ready: true }),
    prepare: async () => { calls.push(["prepare", purchase.amount]); return { phase: "ready" }; },
    pay: async () => { calls.push(["pay", purchase.amount]); return { phase: "submitted" }; },
  }) });
  assert.equal((await request("browser/check", { body: { amount: "25.00" } })).status, 200);
  for (const operation of ["prepare", "pay"]) {
    assert.equal((await request(operation, { body: { amount: "300.00" } })).status, 409);
  }
  assert.deepEqual(calls, []);
  assert.equal((await request("prepare", { body: { amount: "25.00" } })).status, 200);
  assert.deepEqual(calls, [["prepare", "25.00"]]);
});

test("a new order can select a different amount before requesting its credential", async (t) => {
  const calls = [];
  const request = await serve(t, { createRunner: ({ purchase }) => ({
    status: () => ({ phase: "ready", paymentAttempted: false }),
    close: async () => { calls.push(["close", purchase.amount]); },
    checkBrowser: async () => { calls.push(["check", purchase.amount]); return { ready: true }; },
  }) });
  assert.equal((await request("browser/check", { body: { amount: "25.00" } })).status, 200);
  assert.equal((await request("browser/check", { body: { amount: "50.00" } })).status, 200);
  assert.deepEqual(calls, [["check", "25.00"], ["close", "25.00"], ["check", "50.00"]]);
});
