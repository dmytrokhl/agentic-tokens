import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { installVisaLocalRoutes } from "../visa-local.js";

async function serve(t, options = {}) {
  const calls = [];
  const app = express();
  app.use(express.json());
  const enabled = installVisaLocalRoutes(app, { apiUrl: "http://localhost:8081", fetchImpl: async (...args) => {
    calls.push(args);
    return Response.json({ data: { attributes: { state: "registration_ready" } } });
  }, ...options });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = ({ path = "/api/visa-local/agentic-tokens/token-one/device-attestations", headers, body = { data: { type: "device_attestations", attributes: { client_ref_id: "test-reference", preparation: true } } }, method = "POST" } = {}) => fetch(`${base}${path}`, {
    method,
    headers: { Origin: base, "Content-Type": "application/vnd.api+json", Authorization: "Bearer fixture-token", ...headers },
    ...(method === "POST" && { body: JSON.stringify(body) }),
  });
  return { calls, request, enabled };
}

test("local attestation forwards JSON API payload, bearer and 3DS presentation without replacement", async (t) => {
  const { calls, request } = await serve(t);
  const body = { data: { type: "device_attestations", attributes: { client_ref_id: "same-reference", continuation: "web_challenge", issuer_auth_code: "test-code", browserData: "fixture-browser", sessionContext: "fixture-context" } } };
  const response = await request({ body, headers: { "X-VGS-3DS-Presentation": "embedded" } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((await response.json()).data.attributes.state, "registration_ready");
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(url, "http://localhost:8081/agentic-tokens/token-one/device-attestations");
  assert.deepEqual(options, { method: "POST", redirect: "error", headers: {
    "Content-Type": "application/vnd.api+json", Authorization: "Bearer fixture-token", "X-VGS-3DS-Presentation": "embedded",
  }, body: JSON.stringify(body) });
});

test("provider outcome errors preserve status and response JSON", async (t) => {
  const error = { error: "vic_upstream_error", detail: "fixture validation", meta: { observability: { trace_id: "fixture-trace" } } };
  const { request } = await serve(t, { fetchImpl: async () => Response.json(error, { status: 422 }) });
  const response = await request();
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), error);
});

test("response media type, body and correlation headers are preserved", async (t) => {
  const body = '{"error":"fixture_error","detail":"verification pending"}';
  const { request } = await serve(t, { fetchImpl: async (_url, options) => {
    assert.equal(options.headers["X-Request-ID"], "client-request");
    assert.equal(options.headers["X-Correlation-ID"], "client-correlation");
    return new Response(body, { status: 409, headers: { "Content-Type": "application/vnd.api+json",
      "X-Request-ID": "upstream-request", "X-Correlation-ID": "upstream-correlation" } });
  } });
  const response = await request({ headers: { "X-Request-ID": "client-request", "X-Correlation-ID": "client-correlation" } });
  assert.equal(response.status, 409);
  assert.match(response.headers.get("content-type"), /^application\/vnd\.api\+json/);
  assert.equal(response.headers.get("x-request-id"), "upstream-request");
  assert.equal(response.headers.get("x-correlation-id"), "upstream-correlation");
  assert.equal(await response.text(), body);
});

test("only fixed verification endpoints exist for local APIs", async (t) => {
  for (const apiUrl of ["https://gw-01-sandbox.vgsapi.com", "http://localhost:8081/other", "http://user:password@localhost:8081", "http://localhost:8081?target=x"]) {
    const { request, enabled, calls } = await serve(t, { apiUrl });
    assert.equal(enabled, false);
    assert.equal((await request()).status, 404);
    assert.equal(calls.length, 0);
  }
  const { request, calls } = await serve(t);
  for (const options of [{ method: "GET" }, { path: "/api/visa-local/agentic-tokens/token-one/other" },
    { path: "/api/visa-local/agentic-tokens/token-one/device-attestations/extra" }]) {
    assert.equal((await request(options)).status, 404);
  }
  assert.equal(calls.length, 0);
});

test("OTP delivery, resend and submission use the same local upstream and preserve the reference", async (t) => {
  const { calls, request } = await serve(t);
  const identifier = "opaque/channel==";
  const delivery = { data: { type: "otp_methods", attributes: { client_ref_id: "same-reference" } } };
  for (const path of [`/api/visa-local/agentic-tokens/token-one/otp/${identifier}`,
    `/api/visa-local/agentic-tokens/token-one/otp/${encodeURIComponent(identifier)}`]) {
    assert.equal((await request({ path, body: delivery })).status, 200);
  }
  const submission = { data: { type: "otp_submissions", attributes: { client_ref_id: "same-reference", otp: "synthetic-code",
    consumer_email: "buyer@example.test", session_context: { secureToken: "synthetic-session" }, browser_data: { language: "en" } } } };
  assert.equal((await request({ path: "/api/visa-local/agentic-tokens/token-one/otp", body: submission })).status, 200);
  assert.deepEqual(calls.map(([url]) => url), [
    "http://localhost:8081/agentic-tokens/token-one/otp/opaque%2Fchannel%3D%3D",
    "http://localhost:8081/agentic-tokens/token-one/otp/opaque%2Fchannel%3D%3D",
    "http://localhost:8081/agentic-tokens/token-one/otp",
  ]);
  assert.deepEqual(calls.map(([, options]) => JSON.parse(options.body)), [delivery, delivery, submission]);
  assert.ok(calls.every(([, options]) => options.headers.Authorization === "Bearer fixture-token"));
  assert.equal((await request({ path: "/api/visa-local/agentic-tokens/token-one/otp/channel", headers: { Origin: "https://other.test" } })).status, 403);
  assert.equal(calls.length, 3);
});

test("invalid origin, content type, authorization and reshaped token paths never reach upstream", async (t) => {
  const { request, calls } = await serve(t);
  for (const [headers, expected] of [
    [{ Origin: "https://example.test" }, 403], [{ Origin: "" }, 403],
    [{ Origin: "http://127.0.0.1:1" }, 403], [{ "Sec-Fetch-Site": "cross-site" }, 403],
    [{ "Content-Type": "text/plain" }, 415], [{ Authorization: "" }, 401],
  ]) assert.equal((await request({ headers })).status, expected);
  assert.equal((await request({ path: "/api/visa-local/agentic-tokens/encoded%2Ftoken/device-attestations" })).status, 400);
  assert.equal(calls.length, 0);
});

test("configured origin and transport failures stay bounded without private error details", async (t) => {
  const mismatch = await serve(t, { appOrigin: "https://localhost:4201" });
  assert.equal((await mismatch.request()).status, 403);
  const { request } = await serve(t, { fetchImpl: async () => { throw new Error("private-provider-message"); } });
  const response = await request();
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /private-provider-message/);
});
