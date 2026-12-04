import assert from "node:assert/strict";
import { test } from "node:test";
import { europeBrowserConfig } from "../europe-config.js";

test("Europe browser verification uses the same environment as token enrollment", () => {
  for (const [VGS_API_URL, expected] of [
    ["https://gw-01-sandbox.vgsapi.com", "sandbox"],
    ["http://localhost:8081", null],
    ["http://127.0.0.1:8081", null],
    ["http://host.docker.internal:8081", null],
    ["https://gw-01-live.vgsapi.com", "live"],
    ["https://unrecognized.example.test", null],
  ]) {
    assert.equal(europeBrowserConfig({ VGS_API_URL }).visaEnvironment, expected);
  }
});
