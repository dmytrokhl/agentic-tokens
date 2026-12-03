import assert from "node:assert/strict";
import { test } from "node:test";
import { caseBDeviceContext, confirmedDeviceDetails, credentialDeviceAttributes, readBrowserDeviceModel } from "../src/certification-device-diagnostic.ts";

const actual = { ip_address: "203.0.113.1", user_agent: "Browser é", device_id: "current-enrolled-device",
  application_name: "VGS Agentic Tokens Demo", device_brand: "Apple", device_type: "Other" };
const options = { mode: "live", productionDeclineTest: true, checkout: false };

test("normal credential paths retain actual device context", () => {
  for (const mode of ["sandbox", "live"]) {
    assert.deepEqual(credentialDeviceAttributes(actual, { ...options, mode }), { device_context: actual });
  }
});

test("explicit no-checkout production diagnostic selects the historical server defaults", () => {
  assert.deepEqual(credentialDeviceAttributes(actual, { ...options, fridayAppInstance: true }), {});
  assert.throws(() => credentialDeviceAttributes(actual, { ...options, fridayAppInstance: true, realDeviceCountry: "UA" }), /cannot be selected together/);
  for (const changes of [{ checkout: true }, { productionDeclineTest: false }, { mode: "sandbox" }]) {
    assert.throws(() => credentialDeviceAttributes(actual, { ...options, ...changes, fridayAppInstance: true }), /without merchant checkout/);
  }
  assert.throws(() => credentialDeviceAttributes(null, { ...options, fridayAppInstance: true }), /browser context/);
});

test("Case B keeps actual device data and explicitly supplies UA without changing the source context", () => {
  const full = caseBDeviceContext(actual, " MacBook Pro ", " Apple ", true);
  assert.deepEqual(credentialDeviceAttributes(full, { ...options, realDeviceCountry: "UA" }), {
    device_context: { ...actual, country_code: "UA", device_model: "MacBook Pro", device_manufacturer: "Apple" },
  });
  assert.equal(actual.country_code, undefined);
  assert.equal(actual.device_model, undefined);
  assert.equal(actual.device_manufacturer, undefined);
});

test("Case B rejects omitted, unconfirmed or oversized hardware details", () => {
  for (const args of [["", "Apple", true], ["MacBook Pro", " ", true], ["MacBook Pro", "Apple", false],
    ["x".repeat(256), "Apple", true], ["MacBook Pro", "x".repeat(256), true]]) {
    assert.throws(() => confirmedDeviceDetails(...args), /actual device model and manufacturer/);
  }
  for (const patch of [{}, { device_model: "MacBook Pro" }, { device_manufacturer: "Apple" }]) {
    assert.throws(() => credentialDeviceAttributes({ ...actual, ...patch }, { ...options, realDeviceCountry: "UA" }), /requires the actual/);
  }
});

test("browser model collection requests only model and does not invent missing hardware", async () => {
  const hints = [];
  assert.equal(await readBrowserDeviceModel({ userAgentData: { getHighEntropyValues: async (requested) => {
    hints.push(requested); return { model: " Pixel 8 " };
  } } }), "Pixel 8");
  assert.deepEqual(hints, [["model"]]);
  for (const source of [{}, { userAgentData: { getHighEntropyValues: async () => ({ model: "" }) } },
    { userAgentData: { getHighEntropyValues: async () => { throw new Error("Access denied"); } } }]) {
    assert.equal(await readBrowserDeviceModel(source), "");
  }
});
