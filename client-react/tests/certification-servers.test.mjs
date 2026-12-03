import assert from "node:assert/strict";
import { test } from "node:test";
import { certificationServerTarget } from "../src/certification-servers.ts";
const servers = [
  { mode: "sandbox", origin: "https://localhost:4204", label: "Sandbox", url: "https://localhost:4204/?flow=visa-eu-dummy-agent" },
  { mode: "live", origin: "https://localhost:4201", label: "Production", url: "https://localhost:4201/?flow=visa-eu-dummy-agent" },
];

test("switching resolves only a fresh journey on a configured local server", () => {
  assert.equal(certificationServerTarget(servers, "sandbox", "https://localhost:4201"), servers[0].url);
  assert.equal(certificationServerTarget(servers, "live", "https://localhost:4204"), servers[1].url);
  assert.throws(() => certificationServerTarget(servers, "sandbox", "https://unconfigured.example"));
  assert.throws(() => certificationServerTarget(servers, "unknown", "https://localhost:4201"));
});

test("server links cannot forward card IDs, credentials, instructions, fragments or remote targets", () => {
  for (const url of ["http://localhost:4204/?flow=visa-eu-dummy-agent", "https://attacker.example/?flow=visa-eu-dummy-agent",
    "https://localhost:4204/?flow=visa-eu-dummy-agent&cardId=private", "https://localhost:4204/?flow=visa-eu-dummy-agent#instruction",
    "https://localhost:4204/other?flow=visa-eu-dummy-agent", "https://user:secret@localhost:4204/?flow=visa-eu-dummy-agent"]) {
    assert.throws(() => certificationServerTarget([{ ...servers[0], url }, servers[1]], "sandbox", servers[1].origin));
  }
});
