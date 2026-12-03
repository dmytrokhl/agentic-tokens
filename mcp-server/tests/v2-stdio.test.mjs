import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const entry = new URL("../src/index.js", import.meta.url).pathname;
test("selected mock stdio excludes publication and uses simulated payment instructions", async (t) => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [entry], stderr: "pipe", env: {
    PATH: process.env.PATH, AGENTIC_MOCK_MODE: "vic-v2-europe", AGENTIC_VISA_AGENT: "synthetic-eu-agent",
    AGENTIC_APP_BASE_URL: "https://localhost:4200", AGENTIC_API_BASE_URL: "https://localhost:4200/api",
    AGENTIC_OPEN_BROWSER: "false", AGENTIC_OPEN_PREVIEW: "false", AGENTIC_CLIENT_MODE: "codex-cli",
    ...(process.env.NODE_EXTRA_CA_CERTS ? { NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS } : {}),
  } });
  const client = new Client({ name: "mock-v2-test", version: "1.0.0" });
  t.after(async () => { await client.close(); });
  await client.connect(transport);
  assert.match(client.getInstructions(), /simulated payment/);
  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name);
  for (const tool of ["authorize_payment", "get_subsequent_credential", "cancel_authorization"]) assert.ok(names.includes(tool));
  for (const tool of ["publish_site", "create_marketing_site", "render_marketing_site"]) assert.equal(names.includes(tool), false);
  assert.match(tools.find((tool) => tool.name === "authorize_payment").description, /no charge or publication/);
});

test("selected mock stdio rejects disabled TLS verification before connecting to services", async () => {
  const { spawnSync } = await import("node:child_process");
  const child = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 10000, env: {
    PATH: process.env.PATH, AGENTIC_MOCK_MODE: "vic-v2-europe", AGENTIC_VISA_AGENT: "synthetic-eu-agent",
    NODE_TLS_REJECT_UNAUTHORIZED: "0", AGENTIC_OPEN_BROWSER: "false", AGENTIC_OPEN_PREVIEW: "false",
  } });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /trusted TLS certificates/);
});
