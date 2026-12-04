import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../src/vgs-agentic-auth.js", import.meta.url), "utf8")
  .replace(/export \{[^}]+\};/, "globalThis.SDK = VgsAgenticAuth; globalThis.readThreeDsResult = readThreeDsResult; globalThis.SessionClass = Session; globalThis.launchThreeDs = launchThreeDs;");
const origin = "https://localhost:9444";
const web = { method: "APP-TO-APP", platformType: "WEB", source: "https://localhost:9444/issuer?existing=1", identifier: "web", requestPayload: "" };
const otp = { method: "OTPSMS", identifier: "sms" };
const copy = (value) => JSON.parse(JSON.stringify(value));

function harness(attrs, { browserOrigin = "https://localhost:4200", providerOrigin = origin, navigatorLanguage = "en-US", invalidMessages = false,
  readyID = "attempt", sessionResult = "COMPLETE", sessionRequestID = "attempt", sessionSetupMs = 0, dropType, responses, apiFailure, browserData = { browserLanguage: "en" }, popupBlocked = false, popupFailure, paymentAssurance = { identifier: "id", fidoBlob: "synthetic-payment" }, sessionContext = { secureToken: "synthetic-session" } } = {}) {
  const listeners = new Set();
  const commands = [];
  const requests = [];
  const frames = [];
  const popups = [];
  const timers = [];
  let serverEurope = true;
  let now = 1_000_000;
  let identity = 0;
  let checkout = "buyer-card-cart";
  const window = {
    location: { origin: browserOrigin },
    setTimeout, clearTimeout, setInterval, clearInterval,
    addEventListener: (_type, handler) => listeners.add(handler),
    removeEventListener: (_type, handler) => listeners.delete(handler),
    open() {
      if (popupBlocked) return null;
      const popup = { closed: false, close() { this.closed = true; },
        postMessage(command, targetOrigin) {
          commands.push({ ...copy(command), targetOrigin, popup: true });
          if (command.type === "AUTHENTICATE") queueMicrotask(() => emit({ contentWindow: popup }, popupFailure || "AUTH_COMPLETE", {
            requestID: "popup-attempt", result: "COMPLETE", assuranceData: paymentAssurance,
          }));
        },
      };
      let href = "about:blank";
      popup.location = { replace(value) { this.href = value; }, get href() { return href; }, set href(value) {
        href = value;
        if (value.includes("/vts-auth/authenticate")) queueMicrotask(() => emit({ contentWindow: popup }, "AUTH_READY", { requestID: "popup-attempt" }));
      } };
      popups.push(popup);
      return popup;
    },
  };
  function emit(frame, type, extra = {}) {
    if (type === dropType) return;
    const event = { origin: providerOrigin, source: frame.contentWindow, data: { type, requestID: "attempt", ...extra } };
    if (invalidMessages) {
      for (const bad of [
        { ...event, origin: "https://attacker.example" },
        { ...event, source: {}, data: { ...event.data, requestID: "other-window" } },
        ...(type === "AUTH_READY" ? [] : [{ ...event, data: { ...event.data, requestID: "stale-attempt", sessionContext: { secureToken: "wrong" } } }]),
      ]) for (const listener of [...listeners]) listener(bad);
    }
    for (const listener of [...listeners]) listener(event);
  }
  const container = {
    appendChild(frame) {
      frames.push(frame);
      queueMicrotask(() => emit(frame, "AUTH_READY", { requestID: readyID }));
    },
  };
  const document = {
    body: container,
    createElement() {
      const frame = { style: {}, remove() { this.removed = true; } };
      frame.contentWindow = {
        postMessage(command, targetOrigin) {
          commands.push({ ...copy(command), targetOrigin });
          if (command.type === "CREATE_AUTH_SESSION") {
            // Respond synchronously to check that the listener exists before the command.
            now += sessionSetupMs;
            emit(frame, "AUTH_SESSION_CREATED", {
              requestID: sessionRequestID, result: sessionResult,
              sessionContext,
              browserData, dfpSessionID: "synthetic-dfp",
            });
          }
          if (command.type === "AUTHENTICATE") queueMicrotask(() => emit(frame, "AUTH_COMPLETE", {
            result: "COMPLETE", assuranceData: { identifier: "payment", fidoBlob: "synthetic-evidence" },
          }));
        },
      };
      return frame;
    },
  };
  const context = vm.createContext({ window, document, URL, AbortController,
    ...(navigatorLanguage === null ? {} : { navigator: { language: navigatorLanguage } }),
    setTimeout: (callback, delay) => { timers.push(delay); return setTimeout(callback, delay); },
    clearTimeout, setInterval, clearInterval,
    Date: class extends Date { static now() { return now; } },
    crypto: { randomUUID: () => `synthetic-attempt-${++identity}` },
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body), headers: options.headers });
      const entry = responses ? responses[requests.length - 1] : attrs;
      const response = typeof entry === "function" ? await entry() : entry;
      return apiFailure ? { ok: false, status: apiFailure.status, json: async () => apiFailure.body }
        : { ok: true, json: async () => ({ data: { attributes: { ...(serverEurope ? { preparation: true } : {}), ...response } } }) };
    },
  });
  vm.runInContext(source, context, { filename: fileURLToPath(new URL("../src/vgs-agentic-auth.js", import.meta.url)) });
  const defaults = {
    tokenId: "selected-token", environment: "local", consumerEmail: "synthetic@example.test",
    mockVppOrigin: origin, mockApiBase: "https://localhost:9446", timeout: 50,
    clientRefId: "reference",
  };
  function callback(data = {}, overrides = {}) {
    const challengeFrame = frames.findLast((frame) => frame.title === "Visa 3DS verification");
    const popup = challengeFrame?.contentWindow || popups.at(-1);
    if (challengeFrame) {
      const result = { status: data.stepupresponse || "approved" };
      const event = { origin: new URL(challengeFrame.src).origin, source: popup, data: JSON.stringify(result), ...overrides };
      for (const listener of [...listeners]) listener(event);
      return;
    }
    const callback = new URL(new URL(popup.location.href).searchParams.get("wpcallback"));
    const event = { origin: callback.origin, source: popup, data: {
      type: "vgs:3ds-result", attempt_id: callback.searchParams.get("attempt_id"),
      stepupresponse: "approved", stepupauthcode: "synthetic-code", ...data,
    }, ...overrides };
    for (const listener of [...listeners]) listener(event);
  }
  return { context, window, emitMessage: event => { for (const listener of [...listeners]) listener(event); },
    create: ({ serverEurope: europe = true, ...options } = {}) => {
      serverEurope = europe;
      const purchase = europe ? { authenticationAmount: "12.34", currencyCode: "978", merchantName: "Example",
        merchantUrl: "https://merchant.example" } : {};
      return new context.SDK({ ...defaults, ...purchase, clientRefId: europe ? "56475345-abcd-8123-9123-123456789abc" : "reference", ...options });
    }, frames, popups, commands, requests, listeners, timers,
    callback, advanceTime: (ms) => { now += ms; }, changeCheckout: (value) => { checkout = value; },
    continuation: { checkoutContext: checkout, getCheckoutContext: () => checkout, callbackUrl: "https://localhost:9445/visa-3ds-callback/" },
  };
}

for (const attributes of [{ status: "CHALLENGE" }, { result: "CHALLENGE" }]) {
  test(`preparation preserves WEB fields and stops before all ceremonies (${Object.keys(attributes)[0]})`, async () => {
    const h = harness({ ...attributes, stepUpRequest: [otp, web] });
    const session = await h.create().startSession();
    assert.equal(session.preparationState, "web_challenge_pending");
    assert.equal(session.needsWebChallenge, true);
    assert.equal(session.needsOtp, false);
    assert.deepEqual(copy(session.webChallenge), web);
    assert.equal(h.frames[0].width, "0");
    assert.equal(h.frames[0].allow, "payment *; publickey-credentials-get *; publickey-credentials-create *");
    assert.deepEqual(h.commands.map((c) => c.type), ["CREATE_AUTH_SESSION"]);
    assert.equal(h.commands[0].client.id, new URL(h.frames[0].src).searchParams.get("apiKey"));
    assert.equal(h.requests.length, 1);
    assert.match(h.requests[0].url, /selected-token\/device-attestations$/);
    assert.deepEqual(h.requests[0].body.data.attributes, {
      browserData: { browserLanguage: "en" }, sessionContext: { secureToken: "synthetic-session" },
      client_ref_id: "56475345-abcd-8123-9123-123456789abc", consumer_email: "synthetic@example.test",
      auth_type: "AUTHENTICATE", reason_code: "PAYMENT", consumer_locale: "en_US",
      authentication_amount: "12.34", currency_code: "978", merchant_name: "Example", merchant_url: "https://merchant.example",
    });
    await assert.rejects(session.authenticate(), { code: "preparation_continuation_unavailable" });
    await assert.rejects(session.requestOtp(otp), /Cannot call requestOtp/);
    await assert.rejects(session.submitOtp("123456"), /Cannot call submitOtp/);
    assert.equal(h.requests.length, 1);
    assert.equal(h.commands.length, 1);
    session.destroy();
    session.destroy();
    assert.deepEqual(h.commands.map((c) => c.type), ["CREATE_AUTH_SESSION", "CLOSE_AUTH_SESSION"]);
    assert.equal(h.listeners.size, 0);
  });
}

for (const action of ["AUTHENTICATE", "REGISTER"]) {
  test(`preparation retains distinct ${action} context without producing payment evidence`, async () => {
    const h = harness({ authenticationContext: { action, endpoint: "opaque", payload: "challenge", identifier: "id" } });
    const session = await h.create({ authenticationAmount: "0", currencyCode: "978", merchantName: "Example" }).startSession();
    assert.equal(session.authenticationAction, action);
    assert.equal(session.preparationState, action === "REGISTER" ? "registration_ready" : "authentication_ready");
    assert.equal(session.needsWebChallenge, false);
    assert.equal(session.needsOtp, false);
    assert.equal(h.requests[0].body.data.attributes.authentication_amount, "0");
    assert.equal(h.requests[0].body.data.attributes.currency_code, "978");
    assert.equal(h.requests[0].body.data.attributes.merchant_name, "Example");
    await assert.rejects(session.authenticate(), { code: "preparation_continuation_unavailable" });
    assert.equal(h.commands.length, 1);
    session.destroy();
  });
}

for (const method of [
  { ...web, platformType: "ANDROID" }, { ...web, method: "OTPSMS" },
  { ...web, method: "OTHER" }, { ...web, platformType: undefined },
]) {
  test(`WEB dispatch requires both exact fields: ${method.method}/${method.platformType}`, async () => {
    const h = harness({ status: "CHALLENGE", stepUpRequest: [method] });
    const session = await h.create().startSession();
    assert.equal(session.needsWebChallenge, false);
    assert.equal(session.webChallenge, null);
    assert.equal(session.needsOtp, false);
    assert.equal(session.preparationState, "unsupported_challenge");
    session.destroy();
  });
}

test("preparation accepts only its provider window, origin, and current requestID", async () => {
  const h = harness({ authenticationContext: { action: "AUTHENTICATE" } }, { invalidMessages: true });
  const session = await h.create().startSession();
  assert.equal(h.requests[0].body.data.attributes.sessionContext.secureToken, "synthetic-session");
  session.destroy();
});

for (const incomplete of [{ sessionResult: "INCOMPLETE" }, { sessionContext: {} }]) {
  test(`incomplete browser context stops before any ceremony: ${JSON.stringify(incomplete)}`, async () => {
    const h = harness({}, incomplete);
    await assert.rejects(h.create().startSession(), /Incomplete browser session context/);
    assert.equal(h.requests.length, incomplete.sessionResult ? 0 : 1);
    assert.equal(h.frames[0].removed, true);
    assert.equal(h.listeners.size, 0);
  });
}

test("a new preparation obtains fresh browser context instead of saving the session", async () => {
  const h = harness({ authenticationContext: { action: "AUTHENTICATE" } });
  const sdk = h.create();
  const first = await sdk.startSession();
  first.destroy();
  const second = await sdk.startSession();
  assert.equal(h.frames.length, 2);
  assert.equal(h.requests.length, 2);
  assert.equal(h.commands.filter((c) => c.type === "CREATE_AUTH_SESSION").length, 2);
  second.destroy();
});

for (const options of [
  { environment: "sandbox" }, { mockVppOrigin: "https://provider.example" },
  { mockVppOrigin: `${origin}/` }, { mockVppOrigin: `${origin}/path` },
  { mockVppOrigin: `${origin}?key=value` }, { mockVppOrigin: "https://user:pass@localhost:9444" },
  { mockVppOrigin: "javascript:alert(1)" }, { mockVppOrigin: "" },
  { mockApiBase: "https://api.example" }, { mockApiBase: "" }, { mockApiBase: null }, { mockVppOrigin: undefined },
]) {
  test(`mock configuration rejects a nonlocal or inexact origin: ${JSON.stringify(options)}`, () => {
    assert.throws(() => harness({}).create(options), /Mock/);
  });
}

test("mock configuration rejects a remote merchant", () => {
  assert.throws(() => harness({}, { browserOrigin: "https://merchant.example" }).create(), /loopback/);
});

test("the removed constructor switch cannot activate Europe on a default tenant", async () => {
  const h = harness({ passkey_required: false, status: "APPROVED" });
  const result = await h.create({ serverEurope: false, preparationMode: "vic-v2-europe" }).verify();
  assert.equal(result.status, "verified");
  assert.deepEqual(copy(result.assuranceData), []);
  assert.equal(h.requests[0].body.data.attributes.preparation, undefined);
});

test("legacy passkey flow keeps default purchase inputs and returns assurance data", async () => {
  const h = harness({ authenticationContext: { action: "AUTHENTICATE" } });
  const session = await h.create({ serverEurope: false }).startSession();
  assert.equal(h.requests[0].body.data.attributes.preparation, undefined);
  assert.equal(h.requests[0].body.data.attributes.authentication_amount, "100");
  assert.equal(h.requests[0].body.data.attributes.currency_code, "840");
  assert.equal(Object.hasOwn(h.commands[0], "client"), false);
  assert.equal(h.frames[0].allow, "publickey-credentials-get *; publickey-credentials-create *");
  const assurance = await session.authenticate();
  assert.equal(assurance[0].methodResults.fidoAssertionData.code, "synthetic-evidence");
  assert.deepEqual(h.commands.map((c) => c.type), ["CREATE_AUTH_SESSION", "AUTHENTICATE", "CLOSE_AUTH_SESSION"]);
  session.destroy();
});

for (const request of [null, false, "", 0]) {
  test(`existing constructor accepts a falsey transport (${JSON.stringify(request)})`, async () => {
    const h = harness({ passkey_required: false, status: "APPROVED" }, { providerOrigin: "https://sbx.vts.auth.visa.com" });
    const result = await h.create({ serverEurope: false, request,
      mockVppOrigin: undefined, mockApiBase: undefined }).verify();
    assert.equal(result.status, "verified");
    assert.deepEqual(copy(result.assuranceData), []);
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].body.data.attributes.preparation, undefined);
    assert.equal(h.frames[0].removed, true);
  });
}

test("existing Visa calls ignore Europe-only checkout and presentation options", async () => {
  const h = harness({ authenticationContext: { action: "AUTHENTICATE" } });
  const checkoutContext = {};
  checkoutContext.self = checkoutContext;
  const result = await h.create({ serverEurope: false, checkoutContext,
    startDeviceBinding: true, threeDsPresentation: "customer-presentation", beforePopupNavigate: {},
  }).verify();
  assert.equal(result.status, "verified");
  assert.equal(result.assuranceData[0].methodResults.fidoAssertionData.code, "synthetic-evidence");
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].body.data.attributes.start_device_binding, undefined);
  assert.equal(h.popups.length, 0);
  assert.equal(h.frames[0].removed, true);
});

test("existing constructor reports an unknown environment before new option errors", () => {
  const h = harness({});
  assert.throws(() => h.create({ serverEurope: false, environment: "unknown", request: null }),
    /Unknown environment/);
});

for (const missing of ["authenticationAmount", "currencyCode"]) {
  test(`Europe never uses a default purchase value for missing ${missing}`, async () => {
    const h = harness({ authenticationContext: { action: "AUTHENTICATE" } });
    await assert.rejects(h.create({ [missing]: undefined }).startSession(), { code: "purchase_context_required" });
    const key = missing === "authenticationAmount" ? "authentication_amount" : "currency_code";
    assert.equal(h.requests[0].body.data.attributes[key], null);
    assert.equal(h.frames[0].removed, true);
    assert.equal(h.popups.length, 0);
  });
}

for (const authenticationAmount of [0, false, ""]) {
  test(`Europe preserves an invalid amount for validation instead of substituting 100 (${JSON.stringify(authenticationAmount)})`, async () => {
    const h = harness({ authenticationContext: { action: "AUTHENTICATE" } });
    await assert.rejects(h.create({ authenticationAmount }).startSession(), { code: "purchase_context_required" });
    assert.equal(h.requests[0].body.data.attributes.authentication_amount, authenticationAmount);
    assert.equal(h.frames[0].removed, true);
    assert.equal(h.popups.length, 0);
  });
}

test("legacy OTP delivery and submission remain available", async () => {
  const h = harness({}, { responses: [
    { status: "CHALLENGE", stepUpRequest: [otp], passkey_required: false }, {}, { status: "VALIDATED" },
  ] });
  const session = await h.create({ serverEurope: false }).startSession();
  assert.equal(session.needsOtp, true);
  await session.requestOtp(otp);
  await session.submitOtp("123456");
  assert.equal(h.requests[2].body.data.attributes.preparation, undefined);
  assert.deepEqual(copy(await session.authenticate()), []);
  assert.equal(h.requests.length, 3);
  session.destroy();
});

for (const attrs of [{}, { authenticationContext: { action: "AUTHENTICATE", endpoint: "ZW5kcG9pbnQ", authenticationRequest: "cGF5bG9hZA" } }, { authenticationContext: { action: "REGISTER" } },
  { authenticationContext: { action: "OTHER", endpoint: "e", payload: "p", identifier: "i" } }]) {
  test(`missing or unknown context does not imply preparation is ready: ${JSON.stringify(attrs)}`, async () => {
    const h = harness(attrs);
    const session = await h.create().startSession();
    assert.equal(session.preparationState, "unsupported_context");
    await assert.rejects(session.authenticate(), { code: "preparation_continuation_unavailable" });
    assert.equal(h.commands.length, 1);
    session.destroy();
  });
}

for (const dropType of ["AUTH_READY", "AUTH_SESSION_CREATED"]) {
  test(`timeout during ${dropType} cleans up without an attestation request`, async () => {
    const h = harness({}, { dropType });
    await assert.rejects(h.create({ timeout: 5 }).startSession(), /Timeout/);
    assert.equal(h.requests.length, 0);
    assert.equal(h.frames[0].removed, true);
    assert.equal(h.listeners.size, 0);
  });
}

const registerContext = { action: "REGISTER", endpoint: "opaque-register", payload: "opaque-challenge", identifier: "registration" };
const paymentContext = { action: "AUTHENTICATE", endpoint: "opaque-payment", payload: "opaque-challenge", identifier: "id" };

for (const returnedIdentifier of [undefined, "returned-payment-id"]) {
  test(`PAYMENT retains its identifier when the optional response field is ${returnedIdentifier}`, async () => {
    const h = harness({ authenticationContext: { ...paymentContext, identifier: "context-payment-id" } }, {
      paymentAssurance: { fidoBlob: "synthetic-payment", ...(returnedIdentifier ? { identifier: returnedIdentifier } : {}) },
    });
    const session = await h.create(h.continuation).startSession();
    try {
      const evidence = await session.authenticate();
      assert.equal(evidence[0].methodResults.identifier, returnedIdentifier ?? "context-payment-id");
      assert.equal(evidence[0].methodResults.fidoAssertionData.code, "synthetic-payment");
      assert.equal(evidence[0].verificationEntity, "10");
      assert.equal(session.preparationState, "complete");
    } finally { session.destroy(); }
  });
}

test("PAYMENT context identifier cannot replace missing FIDO evidence", async () => {
  const h = harness({ authenticationContext: paymentContext }, { paymentAssurance: {} });
  const session = await h.create(h.continuation).startSession();
  try {
    await assert.rejects(session.authenticate(), { code: "payment_evidence_unavailable" });
    assert.equal(session.preparationState, "failed");
  } finally { session.destroy(); }
});

test("WEB callback completion then REGISTER then PAYMENT require separate continuation and never reuse registration evidence", async () => {
  const h = harness({}, { responses: [
    { status: "CHALLENGE", stepUpRequest: [web] },
    { authenticationContext: registerContext }, { authenticationContext: paymentContext },
  ] });
  const sdk = h.create(h.continuation);
  const session = await sdk.startSession();
  const challenge = session.authenticate();
  assert.equal(h.popups.length, 1);
  const launch = new URL(h.popups[0].location.href);
  assert.equal(launch.searchParams.get("existing"), "1");
  const returned = new URL(launch.searchParams.get("wpcallback"));
  assert.equal(returned.searchParams.get("frontend_origin"), "https://localhost:4200");
  assert.equal(returned.searchParams.has("secureToken"), false);
  h.callback();
  assert.deepEqual(copy(await challenge), { status: "registration_ready" });
  assert.equal(h.requests[1].body.data.attributes.issuer_auth_code, "synthetic-code");
  assert.equal(h.requests[1].body.data.attributes.continuation, "web_challenge");
  h.callback();
  assert.equal(h.requests.length, 2);
  assert.deepEqual(copy(await session.authenticate()), { status: "awaiting_payment" });
  assert.equal(h.requests.length, 3);
  assert.equal(h.requests[2].body.data.attributes.continuation, "registration_complete");
  assert.ok(h.requests.every(request => !Object.hasOwn(request.body.data.attributes, "preparation")));
  assert.equal(h.requests[2].body.data.attributes.authentication_amount, "12.34");
  assert.equal(h.commands.filter((c) => c.type === "AUTHENTICATE").length, 1);
  assert.equal(h.popups.length, 1);
  const evidence = await session.authenticate();
  assert.equal(h.popups.length, 2);
  assert.equal(h.commands.filter((c) => c.type === "CREATE_AUTH_SESSION").length, 1);
  assert.equal(evidence[0].methodResults.fidoAssertionData.code, "synthetic-payment");
  assert.equal(evidence[0].verificationEntity, "10");
  assert.equal(h.commands.filter((c) => c.popup && c.type === "AUTHENTICATE")[0].authenticationContext.action, "AUTHENTICATE");
  await assert.rejects(session.authenticate(), /Cannot call/);
  session.destroy();
});

for (const [result, code] of [["declined", "verification_declined"], ["failure", "verification_failed"], ["unexpected", "invalid_callback"]]) {
  test(`issuer ${result} never fetches registration or payment context`, async () => {
    const h = harness({ status: "CHALLENGE", stepUpRequest: [web] });
    const session = await h.create(h.continuation).startSession();
    const pending = session.authenticate();
    h.callback({ stepupresponse: result });
    await assert.rejects(pending, { code });
    assert.equal(h.requests.length, 1);
    assert.equal(h.popups[0].closed, true);
    session.destroy();
  });
}

test("approval without authentication code requests registration options", async () => {
  const h = harness({}, { responses: [
    { status: "CHALLENGE", stepUpRequest: [web] },
    { authenticationContext: registerContext },
  ] });
  const session = await h.create(h.continuation).startSession();
  const pending = session.authenticate();
  h.callback({ stepupauthcode: undefined });
  assert.deepEqual(copy(await pending), { status: "registration_ready" });
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].body.data.attributes.issuer_auth_code, undefined);
  session.destroy();
});

for (const override of [{ origin: "https://evil.example" }, { source: {} }]) {
  test(`callback rejects mismatched origin or window: ${JSON.stringify(override)}`, async () => {
    const h = harness({}, { responses: [{ status: "CHALLENGE", stepUpRequest: [web] }, { authenticationContext: registerContext }] });
    const session = await h.create(h.continuation).startSession();
    const pending = session.authenticate();
    h.callback({}, override);
    assert.equal(h.requests.length, 1);
    h.callback();
    await pending;
    assert.equal(h.requests.length, 2);
    session.destroy();
  });
}

test("a stale callback attempt fails without backend completion", async () => {
  const h = harness({ status: "CHALLENGE", stepUpRequest: [web] });
  const session = await h.create(h.continuation).startSession();
  const pending = session.authenticate();
  h.callback({ attempt_id: "stale-attempt" });
  await assert.rejects(pending, { code: "callback_attempt_mismatch" });
  assert.equal(h.requests.length, 1);
  session.destroy();
});

test("checkout changes during callback prevent continuation", async () => {
  const h = harness({ status: "CHALLENGE", stepUpRequest: [web] });
  const session = await h.create(h.continuation).startSession();
  const pending = session.authenticate();
  h.changeCheckout("different-buyer-card-cart");
  h.callback();
  await assert.rejects(pending, { code: "checkout_context_changed" });
  assert.equal(h.requests.length, 1);
  session.destroy();
});

for (const change of ["tokenId", "authenticationAmount", "clientRefId"]) {
  test(`changed ${change} prevents continuation`, async () => {
    const h = harness({ authenticationContext: paymentContext });
    const sdk = h.create(h.continuation);
    const session = await sdk.startSession();
    sdk[change] = "changed";
    await assert.rejects(session.authenticate(), { code: "checkout_context_changed" });
    assert.equal(h.popups.length, 0);
    session.destroy();
  });
}

test("elapsed time alone does not reject a browser session", async () => {
  const h = harness({ authenticationContext: paymentContext });
  const session = await h.create(h.continuation).startSession();
  h.advanceTime(900_000);
  assert.equal((await session.authenticate())[0].verificationEntity, "10");
  assert.equal(h.requests.length, 1);
  session.destroy();
});

test("blocked popup stops without backend continuation", async () => {
  const h = harness({ authenticationContext: paymentContext }, { popupBlocked: true });
  const session = await h.create(h.continuation).startSession();
  await assert.rejects(session.authenticate(), { code: "popup_blocked" });
  assert.equal(h.requests.length, 1);
  session.destroy();
});

for (const failure of ["AUTH_FAILED", "AUTH_CANCELLED", "AUTH_NOT_SUPPORTED", "AUTH_NOT_PERFORMED"]) {
  test(`PAYMENT ${failure} never returns evidence`, async () => {
    const h = harness({ authenticationContext: paymentContext }, { popupFailure: failure });
    const session = await h.create(h.continuation).startSession();
    await assert.rejects(session.authenticate(), { code: failure.toLowerCase() });
    session.destroy();
  });
}

test("destroy cancels a pending callback and removes its listeners", async () => {
  const h = harness({ status: "CHALLENGE", stepUpRequest: [web] });
  const session = await h.create(h.continuation).startSession();
  const pending = session.authenticate();
  session.destroy();
  await assert.rejects(pending, { code: "verification_cancelled" });
  assert.equal(h.listeners.size, 0);
  assert.equal(h.popups[0].closed, true);
});

test("callback timeout stops without provider completion", async () => {
  const h = harness({ status: "CHALLENGE", stepUpRequest: [web] });
  const session = await h.create(h.continuation).startSession();
  await assert.rejects(session.authenticate(), { code: "verification_timeout" });
  assert.equal(h.listeners.size, 0);
  assert.equal(h.requests.length, 1);
  session.destroy();
});

test("issuer and registration waits have no default time limit", async () => {
  const h = harness({}, { responses: [
    { status: "CHALLENGE", stepUpRequest: [web] },
    { authenticationContext: registerContext }, { authenticationContext: paymentContext },
  ] });
  const session = await h.create({ ...h.continuation, timeout: undefined }).startSession();
  const timerCount = h.timers.length;
  const issuer = session.authenticate();
  assert.equal(h.timers.length, timerCount);
  h.callback();
  await issuer;
  h.advanceTime(45_000);
  await session.authenticate();
  assert.equal(h.timers.length, timerCount);
  session.destroy();
});

test("browser session setup time does not set a token deadline", async () => {
  const h = harness({ authenticationContext: paymentContext }, { sessionSetupMs: 10_000 });
  const session = await h.create({ ...h.continuation, timeout: undefined }).startSession();
  h.advanceTime(900_000);
  assert.equal((await session.authenticate())[0].verificationEntity, "10");
  session.destroy();
});


test("closing the issuer window is cancellation rather than timeout", async () => {
  const h = harness({ status: "CHALLENGE", stepUpRequest: [web] });
  const session = await h.create({ ...h.continuation, timeout: 500 }).startSession();
  const pending = session.authenticate();
  h.popups[0].close();
  await assert.rejects(pending, { code: "verification_cancelled" });
  assert.equal(h.requests.length, 1);
  assert.equal(h.listeners.size, 0);
  session.destroy();
});

test("session context changed during WEB callback stops without completion", async () => {
  const h = harness({ status: "CHALLENGE", stepUpRequest: [web] });
  const session = await h.create(h.continuation).startSession();
  const pending = session.authenticate();
  session._sessionContext.secureToken = "different-session";
  h.callback();
  await assert.rejects(pending, { code: "checkout_context_changed" });
  assert.equal(h.requests.length, 1);
  session.destroy();
});

test("issuer callback can continue after elapsed time", async () => {
  const h = harness({}, { responses: [
    { status: "CHALLENGE", stepUpRequest: [web] }, { authenticationContext: registerContext },
  ] });
  const session = await h.create(h.continuation).startSession();
  const pending = session.authenticate();
  h.advanceTime(900_000);
  h.callback();
  assert.deepEqual(copy(await pending), { status: "registration_ready" });
  assert.equal(h.requests.length, 2);
  session.destroy();
});


test("EU verification retains merchant URL and locale through registration continuation", async () => {
  const h = harness({}, { responses: [{ status: "CHALLENGE", stepUpRequest: [web] }, { authenticationContext: registerContext }] });
  const values = { merchantUrl: "https://shop.example", merchantName: "Shop", consumerLocale: "en_GB", authenticationAmount: "456.37", currencyCode: "978" };
  const session = await h.create({ ...h.continuation, ...values }).startSession();
  const continuation = session.authenticate();
  h.callback();
  await continuation;
  for (const request of h.requests) {
    const attrs = request.body.data.attributes;
    assert.equal(attrs.merchant_url, values.merchantUrl);
    assert.equal(attrs.consumer_locale, values.consumerLocale);
    assert.equal(attrs.authentication_amount, values.authenticationAmount);
  }
  session.destroy();
});

for (const field of ["status", "result"]) {
  for (const method of ["OTPSMS", "OTPEMAIL", "OTPONLINEBANKING"]) {
    test(`Europe rejects an OTP-only ${field} challenge for ${method}`, async () => {
      const h = harness({ [field]: "CHALLENGE", stepUpRequest: [{ method, identifier: "otp" }] });
      const auth = h.create(h.continuation);
      const session = await auth.startSession();
      assert.equal(session.preparationState, "unsupported_challenge");
      assert.equal(session.needsOtp, false);
      assert.deepEqual(copy(session.otpMethods), []);
      await assert.rejects(session.requestOtp(otp), /Cannot call requestOtp/);
      await assert.rejects(session.submitOtp("123456"), /Cannot call submitOtp/);
      await assert.rejects(auth.verify({ session, onChallenge: () => assert.fail("Unexpected OTP form") }),
        { code: "unsupported_challenge" });
      assert.equal(h.requests.length, 1);
      assert.equal(h.frames[0].removed, true);
    });
  }
}

test("iframe 3DS uses the native issuer message and validates origin and source before continuation", async () => {
  const h = harness({}, { responses: [
    { status: "CHALLENGE", stepUpRequest: [web] },
    { authenticationContext: registerContext }, { authenticationContext: paymentContext },
  ] });
  const session = await h.create({ ...h.continuation, threeDsPresentation: "iframe" }).startSession();
  const pending = session.authenticate();
  const challengeFrame = h.frames[1];
  assert.equal(challengeFrame.title, "Visa 3DS verification");
  assert.equal(challengeFrame.allow, "payment *; publickey-credentials-get *; publickey-credentials-create *");
  assert.equal(h.popups.length, 0);
  assert.equal(new URL(challengeFrame.src).searchParams.get("wpcallback"), "postmessage");
  h.callback({}, { origin: "https://evil.example" });
  h.callback({}, { source: h.frames[0].contentWindow });
  assert.equal(h.requests.length, 1);
  h.callback();
  assert.deepEqual(copy(await pending), { status: "registration_ready" });
  assert.equal(h.requests[1].body.data.attributes.continuation, "web_challenge");
  assert.equal(challengeFrame.removed, true);
  await session.authenticate();
  await session.authenticate();
  assert.equal(h.popups.length, 1);
  assert.equal(h.popups[0].closed, true);
  session.destroy();
});

for (const outcome of ["declined", "failure", "stale", "cancel", "timeout"]) {
  test(`iframe 3DS cleans up on ${outcome} without backend completion`, async () => {
    const h = harness({ status: "CHALLENGE", stepUpRequest: [web] });
    const session = await h.create({ ...h.continuation, threeDsPresentation: "iframe", timeout: outcome === "timeout" ? 1 : 50 }).startSession();
    const pending = session.authenticate();
    const frame = h.frames[1];
    if (outcome === "cancel") session.destroy();
    else if (outcome === "stale") { session._sessionContext.secureToken = "stale"; h.callback(); }
    else if (outcome !== "timeout") h.callback({ stepupresponse: outcome });
    await assert.rejects(pending);
    assert.equal(frame.removed, true);
    assert.equal(h.requests.length, 1);
    session.destroy();
    assert.equal(h.listeners.size, 0);
  });
}
test("Europe response rejects unknown 3DS presentation values", async () => {
  await assert.rejects(harness({}).create({ threeDsPresentation: "embedded" }).startSession(), /Unknown 3DS presentation/);
});


test("changing 3DS presentation during an iframe attempt invalidates continuation", async () => {
  const h = harness({ status: "CHALLENGE", stepUpRequest: [web] });
  const sdk = h.create({ ...h.continuation, threeDsPresentation: "iframe" });
  const session = await sdk.startSession();
  const pending = session.authenticate();
  sdk.threeDsPresentation = "popup";
  h.callback();
  await assert.rejects(pending, { code: "checkout_context_changed" });
  assert.equal(h.requests.length, 1);
  assert.equal(h.frames[1].removed, true);
  session.destroy();
});


test("iframe issuer messages ignore malformed data and never forward statusReason or authentication codes", async () => {
  const h = harness({}, { responses: [
    { status: "CHALLENGE", stepUpRequest: [web] }, { authenticationContext: registerContext },
  ] });
  const session = await h.create({ ...h.continuation, callbackUrl: undefined, threeDsPresentation: "iframe" }).startSession();
  const pending = session.authenticate();
  for (const data of [null, "bad JSON", "null", JSON.stringify({ status: "unknown" }), { status: "approved" },
    JSON.stringify({ type: "vgs:3ds-result", stepupresponse: "approved" })]) h.callback({}, { data });
  assert.equal(h.requests.length, 1);
  h.callback({}, { data: JSON.stringify({ status: "approved", statusReason: "untrusted reason", stepupauthcode: "untrusted code" }) });
  await pending;
  assert.equal(h.requests[1].body.data.attributes.issuer_auth_code, undefined);
  assert.equal(JSON.stringify(h.requests).includes("untrusted"), false);
  session.destroy();
});

test("sandbox issuer redirect origin uses only the exact www alias", async () => {
  const realWeb = { ...web, source: "https://isa.sandbox.consumerapi.digital.visa.com/isa/proxy/synthetic" };
  const h = harness({}, { responses: [
    { status: "CHALLENGE", stepUpRequest: [realWeb] }, { authenticationContext: registerContext },
  ] });
  const session = await h.create({ ...h.continuation, threeDsPresentation: "iframe" }).startSession();
  session._config._mock = false;
  const pending = session.authenticate();
  h.callback({}, { origin: "https://isa.sandbox.consumerapi.digital.visa.com" });
  h.callback({}, { origin: "https://www.isa.sandbox.consumerapi.digital.visa.com.evil.example" });
  assert.equal(h.requests.length, 1);
  h.callback({}, { origin: "https://www.isa.sandbox.consumerapi.digital.visa.com" });
  await pending;
  session.destroy();
});




for (const issuer of [
  { source: "https://isa.sandbox.consumerapi.digital.visa.com", result: "https://www.isa.sandbox.consumerapi.digital.visa.com" },
  { source: "https://isa.consumerapi.digital.visa.com", result: "https://isa.consumerapi.digital.visa.com" },
  { source: "https://www.isa.consumerapi.digital.visa.com", result: "https://www.isa.consumerapi.digital.visa.com" },
]) {
  test(`hosted iframe verification accepts only the active issuer frame tree (${issuer.source})`, async () => {
    const realWeb = { ...web, source: `${issuer.source}/isa/proxy/synthetic` };
    const h = harness({}, { browserOrigin: "https://merchant.example", responses: [
      { status: "CHALLENGE", stepUpRequest: [realWeb] }, { authenticationContext: registerContext },
    ] });
    const sdk = h.create({ ...h.continuation, environment: "live", mockVppOrigin: undefined,
      mockApiBase: undefined, threeDsPresentation: "iframe", callbackUrl: undefined });
    sdk._iframeOrigin = origin;
    const session = await sdk.startSession();
    const pending = session.authenticate();
    const challengeWindow = h.frames[1].contentWindow;
    const nested = { parent: { parent: challengeWindow } };
    const unrelated = {};
    unrelated.parent = unrelated;
    const inaccessible = { get parent() { throw new Error("Frame unavailable"); } };
    for (const source of [null, unrelated, { parent: unrelated }, h.frames[0].contentWindow, inaccessible]) {
      h.callback({}, { origin: issuer.result, source });
    }
    for (const badOrigin of ["https://evil.example", `${issuer.result}.evil.example`,
      issuer.result.includes("www.") ? issuer.result.replace("www.", "") : issuer.result.replace("https://", "https://www.")]) {
      h.callback({}, { origin: badOrigin, source: nested });
    }
    h.callback({}, { origin: issuer.result, source: nested, data: JSON.stringify({ status: "unknown" }) });
    assert.equal(h.requests.length, 1);
    h.callback({}, { origin: issuer.result, source: nested });
    assert.deepEqual(copy(await pending), { status: "registration_ready" });
    assert.equal(h.requests.length, 2);
    assert.equal(h.requests[1].body.data.attributes.issuer_auth_code, undefined);
    assert.equal(h.frames[1].removed, true);
    session.destroy();
    assert.equal(h.listeners.size, 0);
  });
}

test("popup verification keeps the hosted callback protocol for local return addresses", async () => {
  const h = harness({}, { responses: [
    { status: "CHALLENGE", stepUpRequest: [web] }, { authenticationContext: registerContext },
  ] });
  const session = await h.create({ ...h.continuation, callbackUrl: "https://localhost:4200/return" }).startSession();
  session._config._mock = false;
  const pending = session.authenticate();
  const popup = h.popups[0];
  const callback = new URL(new URL(popup.location.href).searchParams.get("wpcallback"));
  assert.equal(callback.origin, "https://localhost:4200");
  assert.ok(callback.searchParams.get("attempt_id"));
  assert.equal(callback.searchParams.get("frontend_origin"), "https://localhost:4200");
  h.callback({}, { source: { parent: popup } });
  assert.equal(h.requests.length, 1);
  h.callback();
  await pending;
  session.destroy();
});
test("local API transport accepts only the current origin and fixed proxy path", () => {
  const h = harness({});
  const options = { mockVppOrigin: undefined, mockApiBase: undefined };
  assert.equal(h.create(options).apiBase, "http://localhost:8081");
  assert.equal(h.create({ ...options, localApiBase: "https://localhost:4200/api/visa-local" }).apiBase,
    "https://localhost:4200/api/visa-local");
  for (const localApiBase of [null, "", "/api/visa-local", "https://other.example/api/visa-local",
    "https://localhost:4201/api/visa-local", "https://localhost:4200/api/visa-local/",
    "https://user:pass@localhost:4200/api/visa-local", "https://localhost:4200/api/visa-local?key=x",
    "https://localhost:4200/api/visa-local#value", "https://localhost:4200/other"]) {
    assert.throws(() => h.create({ ...options, localApiBase }), /localApiBase/);
  }
  for (const environment of ["dev", "sandbox"]) {
    assert.throws(() => h.create({ ...options, environment, localApiBase: "https://localhost:4200/api/visa-local" }), /localApiBase/);
  }
  assert.throws(() => h.create({ localApiBase: "https://localhost:4200/api/visa-local" }), /localApiBase/);
  assert.equal(h.requests.length, 0);
});


test("local API transport sends the attestation to the same-origin proxy", async () => {
  const h = harness({ authenticationContext: { action: "AUTHENTICATE" } });
  const sdk = h.create({ mockVppOrigin: undefined, mockApiBase: undefined,
    localApiBase: "https://localhost:4200/api/visa-local", accessToken: "synthetic-bearer" });
  sdk._iframeOrigin = origin;
  const session = await sdk.startSession();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].url, "https://localhost:4200/api/visa-local/agentic-tokens/selected-token/device-attestations");
  assert.equal(h.requests[0].headers.Authorization, "Bearer synthetic-bearer");
  session.destroy();
});

test("live Visa browser uses the same-origin local API proxy", () => {
  const h = harness({});
  const flow = h.create({ environment: "live", mockVppOrigin: undefined, mockApiBase: undefined,
    localApiBase: "https://localhost:4200/api/visa-local" });
  assert.equal(flow.apiBase, "https://localhost:4200/api/visa-local");
  assert.equal(flow._iframeOrigin, "https://vts.auth.visa.com");
  assert.equal(h.requests.length, 0);
});


test("popup navigation waits for capture preparation for WEB and PAYMENT", async () => {
  for (const payment of [false, true]) {
    const h = harness(payment ? { authenticationContext: paymentContext } : { status: "CHALLENGE", stepUpRequest: [web] });
    let release;
    const prepared = new Promise(resolve => { release = resolve; });
    const session = await h.create({ ...h.continuation, beforePopupNavigate: () => prepared }).startSession();
    const pending = session.authenticate();
    assert.equal(h.popups[0].location.href, "about:blank");
    assert.equal(h.commands.some(command => command.popup && command.type === "AUTHENTICATE"), false);
    release();
    if (payment) await pending;
    else {
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(h.popups[0].location.href.startsWith("https://"));
      h.callback({ stepupresponse: "declined" });
      await assert.rejects(pending, { code: "verification_declined" });
    }
    session.destroy();
  }
});

test("a failed popup capture preparation stops navigation and provider continuation", async () => {
  for (const payment of [false, true]) {
    const h = harness(payment ? { authenticationContext: paymentContext } : { status: "CHALLENGE", stepUpRequest: [web] });
    const session = await h.create({ ...h.continuation, beforePopupNavigate: async () => { throw new Error("Capture unavailable"); } }).startSession();
    await assert.rejects(session.authenticate(), /Capture unavailable/);
    assert.equal(h.popups[0].location.href, "about:blank");
    assert.equal(h.popups[0].closed, true);
    assert.equal(h.requests.length, 1);
    session.destroy();
  }
});

const tick = () => new Promise(resolve => setImmediate(resolve));
const legacyOptions = { serverEurope: false };

test("unified legacy Visa verification returns proof and removes its iframe", async () => {
  const h = harness({ authenticationContext: { action: "AUTHENTICATE" } });
  const auth = h.create(legacyOptions);
  const result = await auth.verify();
  assert.equal(result.status, "verified");
  assert.equal(result.assuranceData[0].methodResults.fidoAssertionData.code, "synthetic-evidence");
  assert.equal(result.raw.assuranceData.fidoBlob, "synthetic-evidence");
  assert.equal(h.frames[0].removed, true);
  assert.equal(h.listeners.size, 0);
});

test("unified Visa OTP awaits actual validation before completing", async () => {
  const h = harness({}, { responses: [
    { status: "CHALLENGE", stepUpRequest: [otp], passkey_required: false }, {}, { status: "VALIDATED" },
  ] });
  const result = await h.create(legacyOptions).verify({ onChallenge: async session => {
    await session.requestOtp(otp);
    await session.submitOtp("synthetic-code");
  } });
  assert.equal(result.status, "verified");
  assert.deepEqual(copy(result.assuranceData), []);
  assert.equal(h.requests.length, 3);
  assert.equal(h.frames[0].removed, true);
});

for (const status of ["CHALLENGE", "PENDING", "PENDING_STEP_UP", "DECLINED", "REJECTED", "EXPIRED", undefined]) {
  test(`unified Visa OTP rejects incomplete validation: ${status}`, async () => {
    const h = harness({}, { responses: [
      { status: "CHALLENGE", stepUpRequest: [otp], passkey_required: false }, {}, { status },
    ] });
    await assert.rejects(h.create(legacyOptions).verify({ onChallenge: async session => {
      await session.requestOtp(otp);
      await session.submitOtp("synthetic-code");
    } }), /OTP verification was not completed/);
    assert.equal(h.frames[0].removed, true);
    assert.equal(h.commands.some(c => c.type === "AUTHENTICATE"), false);
  });
}

for (const dropType of ["AUTH_READY", "AUTH_SESSION_CREATED", "AUTH_COMPLETE"]) {
  test(`unified Visa cancellation cleans up ${dropType}`, async () => {
    const h = harness({ authenticationContext: { action: "AUTHENTICATE" } }, { dropType });
    const controller = new AbortController();
    const pending = h.create(legacyOptions).verify({ signal: controller.signal });
    await tick();
    controller.abort();
    await assert.rejects(pending, { code: "verification_cancelled" });
    assert.equal(h.frames[0].removed, true);
    assert.equal(h.listeners.size, 0);
  });
}

test("unified verification rejects a concurrent operation without opening another iframe", async () => {
  const h = harness({}, { dropType: "AUTH_READY" });
  const auth = h.create(legacyOptions);
  const controller = new AbortController();
  const pending = auth.verify({ signal: controller.signal });
  await assert.rejects(auth.verify(), /already running/);
  assert.equal(h.frames.length, 1);
  controller.abort();
  await assert.rejects(pending, { code: "verification_cancelled" });
});

test("Europe verify preserves separate issuer, registration, and PAYMENT clicks", async () => {
  const h = harness({}, { responses: [
    { status: "CHALLENGE", stepUpRequest: [web] },
    { authenticationContext: registerContext },
    { authenticationContext: paymentContext },
  ] });
  const auth = h.create(h.continuation);
  let result = await auth.verify();
  const session = result.session;
  assert.equal(result.status, "web_challenge_pending");
  assert.equal(h.frames[0].width, "0");
  assert.equal(result.assuranceData, undefined);
  assert.equal(h.popups.length, 0);
  let pending = auth.verify({ session });
  h.callback();
  result = await pending;
  assert.equal(result.status, "registration_ready");
  assert.equal(result.assuranceData, undefined);
  assert.equal(result.session, session);
  assert.equal(h.frames[0].removed, undefined);
  result = await auth.verify({ session });
  assert.equal(result.status, "awaiting_payment");
  assert.equal(result.assuranceData, undefined);
  result = await auth.verify({ session });
  assert.equal(result.status, "verified");
  assert.equal(result.assuranceData[0].methodResults.fidoAssertionData.code, "synthetic-payment");
  assert.equal(h.frames[0].removed, true);
  assert.equal(h.listeners.size, 0);
});

test("aborting a prepared Europe session removes the idle iframe", async () => {
  const h = harness({ authenticationContext: paymentContext });
  const controller = new AbortController();
  const result = await h.create(h.continuation).verify({ signal: controller.signal });
  assert.equal(result.status, "authentication_ready");
  controller.abort();
  assert.equal(h.frames[0].removed, true);
  await assert.rejects(result.session.authenticate(), { code: "verification_cancelled" });
});

test("Europe cancellation closes an issuer popup during capture preparation", async () => {
  const h = harness({ status: "CHALLENGE", stepUpRequest: [web] });
  const auth = h.create({ ...h.continuation, beforePopupNavigate: () => new Promise(() => {}) });
  const { session } = await auth.verify();
  const controller = new AbortController();
  const pending = auth.verify({ session, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: "verification_cancelled" });
  assert.equal(h.popups[0].closed, true);
  assert.equal(h.listeners.size, 0);
});

for (const serverEurope of [false, true]) {
  test(`injected transport owns all Visa API requests (${serverEurope ? "Europe" : "existing"})`, async () => {
    const h = harness({});
    const sent = [];
    const auth = h.create({ ...h.continuation, serverEurope, mockVppOrigin: undefined, mockApiBase: undefined,
      request: async (...args) => {
        sent.push(args);
        return { data: { attributes: { ...(serverEurope ? { preparation: true } : {}), authenticationContext: paymentContext } } };
      } });
    auth._iframeOrigin = origin;
    const session = await auth.startSession();
    assert.equal(sent[0][0], "POST");
    assert.equal(sent[0][1], "/agentic-tokens/selected-token/device-attestations");
    assert.equal(h.requests.length, 0);
    const assurance = await session.authenticate();
    assert.ok(Array.isArray(assurance));
    session.destroy();
  });
}

test("injected transport completes the EU issuer continuation", async () => {
  const h = harness({});
  const sent = [];
  const auth = h.create({ ...h.continuation, mockVppOrigin: undefined, mockApiBase: undefined,
    request: async (...args) => {
      sent.push(args);
      return { data: { attributes: { preparation: true, ...(sent.length === 1
        ? { status: "CHALLENGE", stepUpRequest: [web] } : { authenticationContext: registerContext }) } } };
    } });
  auth._iframeOrigin = origin;
  const session = await auth.startSession();
  const pending = session.authenticate();
  h.callback();
  assert.deepEqual(copy(await pending), { status: "registration_ready" });
  assert.equal(sent[1][2].data.attributes.continuation, "web_challenge");
  assert.equal(sent[1][2].data.attributes.auth_type, "REGISTER");
  assert.equal(sent[1][2].data.attributes.reason_code, "DEVICE_BINDING");
  assert.equal(h.requests.length, 0);
  session.destroy();
});

function mastercardHarness({ changePreparation = p => p, capture, navigatorLanguage } = {}) {
  const h = harness({}, { navigatorLanguage });
  const method = { method: "3DS", identifier: "opaque/method" };
  const payload = {
    accountReference: { srcDigitalCardId: "card/id" },
    authenticationMethod: { authenticationMethodType: "3DS", authenticationSubject: "CARDHOLDER" },
    srcCorrelationId: "correlation", traceId: "trace", srciTransactionId: "transaction",
  };
  const proof = { verificationData: [{ verificationType: "CARDHOLDER", verificationEntity: "03",
    verificationMethod: "01", verificationResults: "01", additionalData: "synthetic-provider-proof" }] };
  const calls = [];
  const auth = h.create({ serverEurope: false, mockVppOrigin: undefined, mockApiBase: undefined,
    environment: "sandbox", tokenId: "card/id", consumerEmail: undefined, clientRefId: "vgs:ms:lookup:reference",
    verificationTimeout: 50, beforePopupNavigate: capture,
    request: async (...args) => {
      calls.push(args);
      const preparation = { data: { id: method.identifier, type: "otp_methods", attributes: {
        method: "3DS", authenticationContext: {
          launch_uri: "https://sandbox.src.mastercard.com/auth?origin=https%3A%2F%2Flocalhost%3A4200",
          authentication_payload: payload,
        },
      } } };
      return changePreparation(preparation);
    } });
  const emit = (action, overrides = {}, eventOverrides = {}) => h.emitMessage({
    source: h.popups[0], origin: "https://sandbox.src.mastercard.com",
    data: { action, payload: { ...payload, authenticationStatus: "COMPLETE", authenticationResult: "AUTHENTICATED",
      assuranceData: proof, ...overrides } }, ...eventOverrides,
  });
  return { ...h, auth, method, calls, emit, proof };
}

test("Mastercard unified verification preserves validated provider proof", async () => {
  const h = mastercardHarness();
  const exchanges = [];
  const pending = h.auth.verify({ method: h.method, onExchange: value => exchanges.push(value) });
  assert.equal(h.popups[0].location.href, "about:blank");
  await tick();
  assert.equal(h.calls[0][1], "/agentic-tokens/card%2Fid/otp/opaque%2Fmethod");
  h.emit("Ready", {}, { origin: "https://attacker.example" });
  h.emit("Ready", {}, { source: {} });
  assert.equal(h.commands.length, 0);
  h.emit("Ready");
  h.emit("Success");
  const result = await pending;
  assert.equal(result.status, "verified");
  assert.deepEqual(copy(result.assuranceData), h.proof);
  assert.equal(exchanges[0].action, "Authenticate");
  assert.equal(h.popups[0].closed, true);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.frames.length, 0);
});

for (const override of [
  { authenticationStatus: "PENDING" }, { authenticationResult: "DECLINED" }, { srcCorrelationId: "other" },
  { traceId: "other" }, { srciTransactionId: "other" }, { accountReference: { srcDigitalCardId: "other" } },
  { assuranceData: {} }, { assuranceData: { verificationData: [] } },
  { assuranceData: { verificationData: [{ verificationType: "CARDHOLDER", verificationEntity: "03",
    verificationMethod: "01", verificationResults: "01", additionalData: " " }] } },
]) {
  test(`Mastercard never reports verified for a rejected or mismatched result: ${JSON.stringify(override)}`, async () => {
    const h = mastercardHarness();
    const pending = h.auth.verify({ method: h.method });
    await tick();
    h.emit("Ready");
    h.emit("Success", override);
    await assert.rejects(pending);
    assert.equal(h.popups[0].closed, true);
    assert.equal(h.listeners.size, 0);
  });
}

test("Mastercard cancellation closes the popup and removes message handlers", async () => {
  const h = mastercardHarness();
  const controller = new AbortController();
  const pending = h.auth.verify({ method: h.method, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: "verification_cancelled" });
  assert.equal(h.popups[0].closed, true);
  assert.equal(h.listeners.size, 0);
});

test("Mastercard refuses an untrusted launch URL before browser navigation", async () => {
  const h = mastercardHarness({ changePreparation: p => {
    p.data.attributes.authenticationContext.launch_uri = "https://attacker.example/auth";
    return p;
  } });
  await assert.rejects(h.auth.verify({ method: h.method }), /trusted Mastercard/);
  assert.equal(h.popups[0].location.href, "about:blank");
  assert.equal(h.popups[0].closed, true);
});

test("Mastercard times out without accepting a missing issuer result", async () => {
  const h = mastercardHarness();
  await assert.rejects(h.auth.verify({ method: h.method }), /timed out/);
  assert.equal(h.popups[0].closed, true);
});

test("Europe popup hooks do not intercept Mastercard verification", async () => {
  const h = mastercardHarness({ capture: () => { throw new Error("Europe-only hook must not run"); } });
  const pending = h.auth.verify({ method: h.method });
  await tick();
  assert.match(h.popups[0].location.href, /^https:\/\/sandbox.src.mastercard.com\/auth/);
  h.emit("Ready");
  h.emit("Success");
  await pending;
});

test("browserContext exposes a copy of the provider browser fields", async () => {
  const h = harness({ authenticationContext: paymentContext }, {
    browserData: { ipAddress: "192.0.2.1", userAgent: "Synthetic Browser", browserLanguage: "en" },
  });
  const session = await h.create().startSession();
  const context = session.browserContext;
  assert.deepEqual(copy(context), { ipAddress: "192.0.2.1", userAgent: "Synthetic Browser" });
  context.ipAddress = "198.51.100.1";
  assert.equal(session.browserContext.ipAddress, "192.0.2.1");
  session.destroy();
});

test("API errors retain their status, code and original response body", async () => {
  const body = { error: "vts_upstream_error", detail: "Synthetic decline", meta: { observability: { trace_id: "trace" } } };
  const h = harness({}, { apiFailure: { status: 409, body } });
  await assert.rejects(h.create().startSession(), error => {
    assert.equal(error.status, 409);
    assert.equal(error.code, "vts_upstream_error");
    assert.deepEqual(copy(error.body), body);
    return true;
  });
  assert.equal(h.frames[0].removed, true);
});

test("API base overrides preserve encoded token path segments", async () => {
  const h = harness({ authenticationContext: paymentContext });
  const auth = h.create({ mockVppOrigin: undefined, mockApiBase: undefined, apiBase: "https://proxy.example/agentic", tokenId: "token/id" });
  auth._iframeOrigin = origin;
  const session = await auth.startSession();
  assert.equal(h.requests[0].url, "https://proxy.example/agentic/agentic-tokens/token%2Fid/device-attestations");
  session.destroy();
});

test("injected transport cancellation does not wait for a pending HTTP call", async () => {
  const h = harness({});
  const controller = new AbortController();
  const auth = h.create({ ...h.continuation, mockVppOrigin: undefined, mockApiBase: undefined,
    request: () => new Promise(() => {}) });
  auth._iframeOrigin = origin;
  const pending = auth.verify({ signal: controller.signal });
  await tick();
  controller.abort();
  await assert.rejects(pending, { code: "verification_cancelled" });
  assert.equal(h.frames[0].removed, true);
  assert.equal(h.listeners.size, 0);
});

for (const fidoBlob of [{}, 123, " "]) {
  test(`Europe rejects malformed PAYMENT proof: ${JSON.stringify(fidoBlob)}`, async () => {
    const h = harness({ authenticationContext: paymentContext }, { paymentAssurance: { identifier: "id", fidoBlob } });
    const auth = h.create(h.continuation);
    const { session } = await auth.verify();
    await assert.rejects(auth.verify({ session }), { code: "payment_evidence_unavailable" });
    assert.equal(h.frames[0].removed, true);
  });
}

test("unified Europe verification rejects unsupported provider context", async () => {
  const h = harness({ authenticationContext: { action: "UNKNOWN" } });
  await assert.rejects(h.create(h.continuation).verify(), { code: "unsupported_context" });
  assert.equal(h.frames[0].removed, true);
  assert.equal(h.popups.length, 0);
});

test("destroy cancels legacy authentication even without an external signal", async () => {
  const h = harness({ authenticationContext: { action: "AUTHENTICATE" } }, { dropType: "AUTH_COMPLETE" });
  const session = await h.create(legacyOptions).startSession();
  const pending = session.authenticate();
  session.destroy();
  await assert.rejects(pending, { code: "verification_cancelled" });
  assert.equal(h.listeners.size, 0);
  assert.equal(h.frames[0].removed, true);
});

test("destroy cancels an unresolved OTP form callback", async () => {
  const h = harness({ status: "CHALLENGE", stepUpRequest: [otp] });
  let session;
  const pending = h.create(legacyOptions).verify({
    onSession: current => { session = current; }, onChallenge: () => new Promise(() => {}),
  });
  await tick();
  session.destroy();
  await assert.rejects(pending, { code: "verification_cancelled" });
  assert.equal(h.listeners.size, 0);
  assert.equal(h.frames[0].removed, true);
});

test("Mastercard popup blocking stops before API preparation", async () => {
  const h = mastercardHarness();
  h.window.open = () => null;
  await assert.rejects(h.auth.verify({ method: h.method }), /Allow popups/);
  assert.equal(h.calls.length, 0);
});

test("Mastercard Error closes the popup without returning proof", async () => {
  const h = mastercardHarness();
  const pending = h.auth.verify({ method: h.method });
  await tick();
  h.emit("Ready");
  h.emit("Error");
  await assert.rejects(pending, /verification failed/);
  assert.equal(h.popups[0].closed, true);
  assert.equal(h.listeners.size, 0);
});

test("Mastercard ignores Success before its Ready handshake", async () => {
  const h = mastercardHarness();
  const controller = new AbortController();
  const pending = h.auth.verify({ method: h.method, signal: controller.signal });
  let settled = false;
  pending.then(() => { settled = true; }, () => { settled = true; });
  await tick();
  h.emit("Success");
  await tick();
  assert.equal(settled, false);
  controller.abort();
  await assert.rejects(pending, { code: "verification_cancelled" });
});

test("closing a Mastercard popup rejects the verification", async () => {
  const h = mastercardHarness();
  h.auth.verificationTimeout = 5000;
  const pending = h.auth.verify({ method: h.method });
  h.popups[0].closed = true;
  await assert.rejects(pending, /window was closed/);
  assert.equal(h.listeners.size, 0);
});

test("destroy prevents late OTP delivery from reviving a legacy session", async () => {
  const h = harness({});
  let release;
  let calls = 0;
  const auth = h.create({ ...legacyOptions, mockVppOrigin: undefined, mockApiBase: undefined,
    request: async () => {
      if (++calls === 1) return { data: { attributes: { status: "CHALLENGE", stepUpRequest: [otp] } } };
      return new Promise(resolve => { release = resolve; });
    } });
  auth._iframeOrigin = origin;
  const session = await auth.startSession();
  const pending = session.requestOtp(otp);
  session.destroy();
  await assert.rejects(pending, { code: "verification_cancelled" });
  release({ data: { attributes: {} } });
  await tick();
  assert.equal(session._state, "destroyed");
});

for (const serverEurope of [false, true]) {
  test(`an already-aborted signal closes a fully initialized session (${serverEurope ? "Europe" : "existing"})`, async () => {
    const h = harness({});
    const config = h.create({ serverEurope });
    const frame = h.context.document.createElement("iframe");
    const controller = new AbortController();
    controller.abort();
    const session = new h.context.SessionClass(config, frame, "request", { secureToken: "token" }, {}, "dfp",
      { data: { attributes: { ...(serverEurope ? { preparation: true } : {}), authenticationContext: paymentContext } } }, controller.signal);
    assert.equal(frame.removed, true);
    assert.equal(session._state, "destroyed");
    assert.equal(session._signal.aborted, true);
    assert.deepEqual(h.commands.map(command => command.type), ["CLOSE_AUTH_SESSION"]);
    await assert.rejects(session.authenticate(), { code: "verification_cancelled" });
  });
}

for (const launchUri of ["", "://not-a-url", "https://["]) {
  test(`malformed Mastercard launch URLs produce an SDK error: ${launchUri}`, async () => {
    const h = mastercardHarness({ changePreparation: p => {
      p.data.attributes.authenticationContext.launch_uri = launchUri;
      return p;
    } });
    await assert.rejects(h.auth.verify({ method: h.method }), error => {
      assert.equal(error.name, "VgsAgenticAuthError");
      assert.match(error.message, /trusted Mastercard verification URL/);
      return true;
    });
    assert.equal(h.popups[0].closed, true);
    assert.equal(h.popups[0].location.href, "about:blank");
  });
}

test("a throwing Mastercard window.open produces an SDK error before API preparation", async () => {
  const h = mastercardHarness();
  h.window.open = () => { throw new Error("Restricted browsing context"); };
  await assert.rejects(h.auth.verify({ method: h.method }), error => {
    assert.equal(error.name, "VgsAgenticAuthError");
    assert.match(error.message, /Allow popups/);
    return true;
  });
  assert.equal(h.calls.length, 0);
  assert.equal(h.listeners.size, 0);
});

for (const attrs of [{ status: "CHALLENGE", stepUpRequest: [web] }, { authenticationContext: paymentContext }]) {
  test(`a throwing Europe window.open retains the popup_blocked error (${attrs.status || "PAYMENT"})`, async () => {
    const h = harness(attrs);
    const session = await h.create(h.continuation).startSession();
    h.window.open = () => { throw new Error("Restricted browsing context"); };
    await assert.rejects(session.authenticate(), { name: "VgsAgenticAuthError", code: "popup_blocked" });
    assert.equal(h.requests.length, 1);
    assert.equal(h.listeners.size, 0);
    session.destroy();
  });
}

for (const immediate of ["timeout", "closed"]) {
  test(`synchronous ${immediate} detection cleans up initialized popup timers`, async () => {
    const h = harness({});
    const listeners = new Set();
    const cleared = new Set();
    const popup = { closed: false, close() { this.closed = true; } };
    let preparations = 0;
    const host = {
      open: () => popup,
      addEventListener: (_type, listener) => listeners.add(listener),
      removeEventListener: (_type, listener) => listeners.delete(listener),
      setInterval(callback) {
        if (immediate === "closed") { popup.closed = true; callback(); }
        return "closed-timer";
      },
      setTimeout(callback) { if (immediate === "timeout") callback(); return "timeout-timer"; },
      clearInterval: id => cleared.add(id),
      clearTimeout: id => cleared.add(id),
    };
    const launched = h.context.launchThreeDs(host, async () => { preparations++; }, "https://merchant.example");
    await assert.rejects(launched.result, error => {
      assert.equal(error.name, "VgsAgenticAuthError");
      assert.match(error.message, immediate === "timeout" ? /timed out/ : /window was closed/);
      return true;
    });
    assert.equal(popup.closed, true);
    assert.equal(listeners.size, 0);
    assert.equal(cleared.has("closed-timer"), true);
    assert.equal(cleared.has("timeout-timer"), true);
    assert.equal(preparations, 0);
  });
}

for (const navigatorLanguage of [null, "not-a-locale"]) {
  test(`Mastercard locale falls back when navigator language is unavailable (${navigatorLanguage})`, async () => {
    const h = mastercardHarness({ navigatorLanguage });
    const pending = h.auth.verify({ method: h.method });
    await tick();
    assert.equal(h.calls[0][2].data.attributes.dpa_locale, "en_US");
    h.emit("Ready");
    h.emit("Success");
    assert.equal((await pending).status, "verified");
  });
}

test("malformed Europe challenge URLs produce an SDK error before a popup opens", async () => {
  const h = harness({ status: "CHALLENGE", stepUpRequest: [{ ...web, source: "://invalid" }] });
  const session = await h.create(h.continuation).startSession();
  await assert.rejects(session.authenticate(), { name: "VgsAgenticAuthError", code: "unsupported_context" });
  assert.equal(h.popups.length, 0);
  assert.equal(h.requests.length, 1);
  session.destroy();
});

test("local API transport rejects an opaque browser origin with an SDK error", () => {
  const h = harness({}, { browserOrigin: "null" });
  assert.throws(() => h.create({ mockVppOrigin: undefined, mockApiBase: undefined,
    localApiBase: "null/api/visa-local" }), { name: "VgsAgenticAuthError" });
  assert.equal(h.requests.length, 0);
});


test("existing Visa session replies may omit the echoed request ID", async () => {
  const h = harness({ authenticationContext: { action: "AUTHENTICATE" } }, { sessionRequestID: null });
  const result = await h.create({ serverEurope: false }).verify();
  assert.equal(result.status, "verified");
  assert.equal(result.assuranceData[0].methodResults.fidoAssertionData.code, "synthetic-evidence");
  assert.equal(h.frames[0].removed, true);
});

test("EU sessions still require an echoed request ID before a ceremony", async () => {
  const h = harness({ authenticationContext: paymentContext }, { sessionRequestID: null });
  await assert.rejects(h.create().startSession(), /Incomplete browser session context/);
  assert.equal(h.commands.some(command => command.type === "AUTHENTICATE"), false);
  assert.equal(h.frames[0].removed, true);
});

for (const reply of [{ readyID: null }, { readyID: 42 }, { sessionRequestID: "different" }, { sessionResult: "INCOMPLETE" }]) {
  test(`existing Visa setup accepts main's session reply ${JSON.stringify(reply)}`, async () => {
    const h = harness({ authenticationContext: { action: "AUTHENTICATE" } }, reply);
    const session = await h.create({ serverEurope: false }).startSession();
    assert.equal(Object.hasOwn(h.commands[0], "client"), false);
    assert.equal(h.requests.length, 1);
    session.destroy();
  });
}

test("EU attestation requires the reference from enrollment", async () => {
  const h = harness({ authenticationContext: paymentContext });
  await assert.rejects(h.create({ clientRefId: "caller-reference" }).startSession(), /clientRefId returned by EU enrollment/);
  assert.equal(Object.hasOwn(h.commands[0], "client"), false);
  assert.equal(h.frames[0].removed, true);
});
