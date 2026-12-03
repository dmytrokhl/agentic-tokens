import assert from "node:assert/strict";
import { test } from "node:test";
import { varsRegistrationRequest } from "../src/vars-registration.ts";

const details = { name: "Test agent", domain: "https://agent.example", description: "Sandbox test agent",
  contactEmail: "operator@example.com", tokenRequestorId: "50123456789" };

test("VARS preparation preserves the assigned TRID and the five AgentCreate fields", () => {
  const result = varsRegistrationRequest({ ...details, name: " Test agent ", unexpected: "not forwarded" });
  assert.deepEqual(result, details);
  assert.equal(result.tokenRequestor, undefined);
  assert.equal(result.agentId, undefined);
});

test("VARS preparation rejects missing details and invalid identities or URLs", () => {
  for (const changes of [{ name: " " }, { description: "" }, { domain: "javascript:alert(1)" },
    { domain: "https://user:password@agent.example" }, { domain: "agent.example" },
    { contactEmail: "invalid" }, { tokenRequestorId: "registry-record-id" }, { tokenRequestorId: "123" }]) {
    assert.throws(() => varsRegistrationRequest({ ...details, ...changes }));
  }
});
