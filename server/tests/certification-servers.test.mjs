import assert from "node:assert/strict";
import { test } from "node:test";
import { certificationServers } from "../certification-servers.js";

const env = { AGENTIC_CERTIFICATION_SANDBOX_APP_ORIGIN: "https://localhost:4204", AGENTIC_CERTIFICATION_LIVE_APP_ORIGIN: "https://localhost:4201" };

test("the two local stacks advertise fixed, credential-free environment addresses", () => {
  for (const mode of ["sandbox", "live"]) {
    const appOrigin = mode === "sandbox" ? env.AGENTIC_CERTIFICATION_SANDBOX_APP_ORIGIN : env.AGENTIC_CERTIFICATION_LIVE_APP_ORIGIN;
    const servers = certificationServers({ mode, appOrigin, env });
    assert.deepEqual(servers.map((server) => server.mode), ["sandbox", "live"]);
    assert.deepEqual(servers.map((server) => server.url), ["https://localhost:4204/?flow=visa-eu-dummy-agent", "https://localhost:4201/?flow=visa-eu-dummy-agent"]);
  }
});

test("an unpaired stack preserves its current origin without offering another server", () => {
  assert.deepEqual(certificationServers({ mode: "sandbox", appOrigin: "http://localhost:3000", env: {} }), [
    { mode: "sandbox", label: "Sandbox", origin: "http://localhost:3000", url: "http://localhost:3000/?flow=visa-eu-dummy-agent" },
  ]);
});

test("remote, insecure, ambiguous and mismatched peer settings fail at startup", () => {
  for (const origin of ["https://attacker.example", "http://localhost:4204", "https://localhost:4204/", "https://localhost:4204?cardId=private", "https://user:secret@localhost:4204", "https://localhost:4201"]) {
    assert.throws(() => certificationServers({ mode: "live", appOrigin: "https://localhost:4201", env: { ...env, AGENTIC_CERTIFICATION_SANDBOX_APP_ORIGIN: origin } }));
  }
  assert.throws(() => certificationServers({ mode: "sandbox", appOrigin: "https://localhost:4999", env }));
});
