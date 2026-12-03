/**
 * VgsAgenticAuth — browser verification for Visa and Mastercard.
 *
 * Wraps the iframe lifecycle, postMessage flow, API calls, and assuranceData
 * transformation into a simple step-by-step API:
 *
 *   const flow = new VgsAgenticAuth({ tokenId, environment, consumerEmail });
 *   const session = await flow.startSession(container);
 *   if (session.needsOtp) {
 *     // integrator picks one of session.otpMethods (e.g. via UI)
 *     await session.requestOtp(chosenMethod);
 *     await session.submitOtp("456789");
 *   }
 *   if (session.needsPasskey) {
 *     // reveal session.iframe for the passkey ceremony
 *   }
 *   const assuranceData = await session.authenticate();
 *
 * Unified browser verification:
 *   const { assuranceData } = await flow.verify({ container, method, onChallenge, signal });
 * Mastercard uses the selected 3DS method and enrollment clientRefId; Visa can discover
 * an OTP challenge through onChallenge(session). Window protocols stay inside this SDK.
 *
 * The flow (OTP and/or passkey) is driven by the server: `needsOtp` and `needsPasskey`
 * come from the device-attestation response. A passkey-exempt tenant reports
 * `needsPasskey === false`; authenticate() then resolves without a passkey ceremony.
 *
 * @module vgs-agentic-auth
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const ENVIRONMENTS = {
  // Internal only — for local development. Not publicly documented.
  local: {
    apiBase: "http://localhost:8081",
    iframeOrigin: "https://sbx.vts.auth.visa.com",
    // public api key
    apiKey: "WJHJ5RL6IHGG1OIRKWML21B9ihFOrGC-unbUUwYmPqRPF3YGs",
  },
  // Internal only. Not publicly documented.
  dev: {
    apiBase: "https://gw-01-sandbox.vgsapi.io",
    iframeOrigin: "https://sbx.vts.auth.visa.com",
    // public api key
    apiKey: "WJHJ5RL6IHGG1OIRKWML21B9ihFOrGC-unbUUwYmPqRPF3YGs",
  },
  sandbox: {
    apiBase: "https://gw-01-sandbox.vgsapi.com",
    iframeOrigin: "https://sbx.vts.auth.visa.com",
    // public api key
    apiKey: "WJHJ5RL6IHGG1OIRKWML21B9ihFOrGC-unbUUwYmPqRPF3YGs",
  },
  live: {
    apiBase: "https://gw-01-live.vgsapi.com",
    iframeOrigin: "https://vts.auth.visa.com",
    // public api key
    apiKey: "G908GCRYXDB09PTM2UCE21sH3cY2Sw4R2xovFpG5JDF57i-FQ"
  },
};

// const CLIENT_APP_ID = "VGSVicProvisionToken";
const CLIENT_APP_ID = "VGS";

// The demo shows the Visa passkey prompt inline. Preparation keeps the iframe hidden.
const VISA_IFRAME_WIDTH = "390";
const VISA_IFRAME_HEIGHT = "400";

// ---------------------------------------------------------------------------
// Error
// ---------------------------------------------------------------------------

class VgsAgenticAuthError extends Error {
  /**
   * @param {string} message
   * @param {object} [opts]
   * @param {number} [opts.status]  HTTP status (when error originates from API)
   * @param {string} [opts.code]    Machine-readable error code from API
   */
  constructor(message, { status, code, body } = {}) {
    super(message);
    this.name = "VgsAgenticAuthError";
    this.status = status ?? null;
    this.code = code ?? null;
    this.body = body;
  }
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

function _verificationError(code, message) {
  return new VgsAgenticAuthError(message, { code });
}

function _matchesBrowserSource(candidate, expected, allowDescendants) {
  const visited = new Set();
  try {
    while (candidate && !visited.has(candidate)) {
      if (candidate === expected) return true;
      if (!allowDescendants) return false;
      visited.add(candidate);
      candidate = candidate.parent;
    }
  } catch { return false; }
  return false;
}

function _browserWait({ source, origin, type, requestID, timeout, assertCurrent, checkClosed = false,
  allowDescendantSource = false, parseData = (data) => data }) {
  let cancel;
  let deliverManual;
  const promise = new Promise((resolve, reject) => {
    let timer;
    let poll;
    let active = true;
    const cleanup = () => {
      active = false;
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener("message", handler);
    };
    const fail = (error) => { cleanup(); reject(error); };
    cancel = () => fail(_verificationError("verification_cancelled", "Verification was cancelled"));
    deliverManual = (data) => {
      if (!active) throw _verificationError("verification_expired", "Verification attempt has ended");
      assertCurrent();
      cleanup();
      resolve(data);
    };
    function handler(event) {
      if (event.origin !== origin || !_matchesBrowserSource(event.source, source, allowDescendantSource)) return;
      const data = parseData(event.data);
      if (requestID && data?.requestID !== requestID) return;
      if (![type, "AUTH_FAILED", "AUTH_CANCELLED", "AUTH_NOT_SUPPORTED", "AUTH_NOT_PERFORMED"].includes(data?.type)) return;
      try {
        assertCurrent();
        if (data.type !== type) {
          throw _verificationError(data.type.toLowerCase(), "Visa verification did not complete");
        }
        cleanup();
        resolve(data);
      } catch (error) { fail(error); }
    }
    window.addEventListener("message", handler);
    if (timeout != null) {
      timer = setTimeout(() => fail(_verificationError("verification_timeout", "Verification timed out")), timeout);
    }
    poll = setInterval(() => {
      try {
        assertCurrent();
        if (checkClosed && source.closed) throw _verificationError("verification_cancelled", "Verification window was closed");
      } catch (error) { fail(error); }
    }, 100);
  });
  return { promise, cancel, deliverManual };
}

function _issuerChallengeOrigin(source) {
  const origins = {
    "https://isa.sandbox.consumerapi.digital.visa.com": "https://www.isa.sandbox.consumerapi.digital.visa.com",
  };
  return origins[source.origin] || source.origin;
}

function _issuerChallengeResult(data) {
  if (typeof data !== "string") return null;
  let result;
  try { result = JSON.parse(data); } catch { return null; }
  if (!result || typeof result !== "object" || !["approved", "declined", "failure"].includes(result.status)) return null;
  return { type: "vgs:3ds-result", stepupresponse: result.status };
}

function _callbackAddress(value, mock) {
  let url;
  try { url = new URL(value); } catch {
    throw _verificationError("callback_configuration_required", "A callback URL is required");
  }
  if (url.username || url.password || url.hash || url.search || url.protocol !== "https:") {
    throw _verificationError("callback_configuration_required", "Use an HTTPS callback URL without query parameters");
  }
  if (mock) _localOrigin(url.origin);
  return url;
}

function _localOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new VgsAgenticAuthError("Mock configuration requires an exact loopback origin");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.origin !== value ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new VgsAgenticAuthError("Mock configuration requires an exact loopback origin");
  }
}

async function _requestJson(apiBase, method, path, body, accessToken, { signal, browserPresentation } = {}) {
  const url = `${apiBase}${path}`;
  const headers = { "Content-Type": "application/vnd.api+json" };
  if (browserPresentation) headers["X-VGS-3DS-Presentation"] = browserPresentation;
  if (accessToken) {
    headers["Authorization"] = `Bearer ${accessToken}`;
  }
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw _cancelled();
    throw new VgsAgenticAuthError(`Network error: ${err.message}`);
  }

  let data;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const msg = data?.detail || data?.error || res.statusText;
    throw new VgsAgenticAuthError(`API ${res.status}: ${msg}`, {
      status: res.status,
      code: data?.error,
      body: data,
    });
  }
  return data;
}

function _sendIframeCommand(iframeEl, origin, requestID, extra) {
  const command = {
    requestID,
    version: "1",
    contentType: "application/json",
    ...extra,
  };
  iframeEl.contentWindow.postMessage(command, origin);
}

/**
 * Listen for a single iframe postMessage of a given type.
 * Resolves with event.data. Rejects on timeout. Cleans up automatically.
 */
function _waitForIframeMessage(origin, expectedType, timeoutMs, { signal, source, requestID } = {}) {
  return new Promise((resolve, reject) => {
    let timer;
    if (signal?.aborted) { reject(_cancelled()); return; }

    function aborted() { cleanup(); reject(_cancelled()); }
    function handler(event) {
      if (event.origin !== origin || (source && event.source !== source())) return;
      if (requestID && event.data?.requestID !== requestID) return;
      if (event.data?.type !== expectedType) return;
      cleanup();
      resolve(event.data);
    }

    function cleanup() {
      clearTimeout(timer);
      window.removeEventListener("message", handler);
      signal?.removeEventListener("abort", aborted);
    }

    signal?.addEventListener("abort", aborted, { once: true });
    window.addEventListener("message", handler);
    timer = setTimeout(() => {
      cleanup();
      reject(
        new VgsAgenticAuthError(
          `Timeout waiting for iframe message "${expectedType}" (${timeoutMs}ms)`,
        ),
      );
    }, timeoutMs);
  });
}

function _transformAssuranceData(rawAssurance, dfpSessionID) {
  return [
    {
      methodResults: {
        identifier: rawAssurance.identifier || "",
        dfpSessionId: dfpSessionID,
        fidoAssertionData: { code: rawAssurance.fidoBlob || "" },
      },
      verificationType: "DEVICE",
      verificationResults: "01",
      verificationMethod: "23",
      verificationTimestamp: String(Math.floor(Date.now() / 1000)),
    },
  ];
}

function _cancelled() {
  return new VgsAgenticAuthError("Verification was cancelled.", { code: "verification_cancelled" });
}

function _withAbort(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(_cancelled());
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

const _record = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function _authUiUrl(value, browserOrigin) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !["sandbox.src.mastercard.com", "src.mastercard.com"].includes(url.hostname)
    || url.port || url.username || url.password || url.pathname !== "/auth" || url.hash
    || url.searchParams.get("origin") !== browserOrigin || [...url.searchParams.keys()].length !== 1) {
    throw new VgsAgenticAuthError("The API did not return a trusted Mastercard verification URL.");
  }
  return url;
}

function readAuthenticationUiPreparation(body, tokenId, identifier, browserOrigin) {
  const resource = body?.data;
  const attrs = resource?.attributes;
  const context = attrs?.authenticationContext;
  if (resource?.type !== "otp_methods" || resource.id !== identifier || attrs?.method !== "3DS" || !_record(context)) {
    throw new VgsAgenticAuthError("The API did not return browser verification context.");
  }
  const payload = context.authentication_payload;
  if (typeof context.launch_uri !== "string" || !_record(payload)
    || payload.accountReference?.srcDigitalCardId !== tokenId
    || payload.authenticationMethod?.authenticationMethodType !== "3DS"
    || payload.authenticationMethod.authenticationSubject !== "CARDHOLDER"
    || typeof payload.srcCorrelationId !== "string" || !payload.srcCorrelationId
    || typeof payload.traceId !== "string" || !payload.traceId) {
    throw new VgsAgenticAuthError("Mastercard verification preparation does not match this card.");
  }
  _authUiUrl(context.launch_uri, browserOrigin);
  return { launch_uri: context.launch_uri, authentication_payload: payload };
}

function readThreeDsResult(value, prepared) {
  const expected = prepared.authentication_payload;
  if (!_record(value) || value.srcCorrelationId !== expected.srcCorrelationId
    || (value.traceId != null && value.traceId !== expected.traceId)
    || (expected.srciTransactionId != null && value.srciTransactionId !== expected.srciTransactionId)
    || (_record(value.accountReference)
      && value.accountReference.srcDigitalCardId !== expected.accountReference.srcDigitalCardId)) {
    throw new VgsAgenticAuthError("Mastercard returned a mismatched verification result. Start a new verification.");
  }
  if (value.authenticationStatus !== "COMPLETE" || value.authenticationResult !== "AUTHENTICATED") {
    throw new VgsAgenticAuthError("Bank verification was not completed successfully. You can try again.");
  }
  const assurance = value.assuranceData;
  if (!_record(assurance) || !Array.isArray(assurance.verificationData)
    || !assurance.verificationData.every(_record) || !assurance.verificationData.some((proof) =>
      proof.verificationType === "CARDHOLDER" && proof.verificationEntity === "03" && proof.verificationMethod === "01"
      && proof.verificationResults === "01" && typeof proof.additionalData === "string" && proof.additionalData.trim())) {
    throw new VgsAgenticAuthError("Mastercard did not return a successful 3DS verification proof.");
  }
  return assurance;
}

/** Open synchronously from the user's click, before awaiting API preparation. */
function launchThreeDs(host, prepare, browserOrigin, onExchange = () => {}, { signal, timeout = 600_000 } = {}) {
  if (signal?.aborted) throw _cancelled();
  const popup = host.open("about:blank", "_blank", "popup,width=480,height=720");
  if (!popup) throw new VgsAgenticAuthError("Allow popups for this site to open bank verification.");
  let settled = false;
  let initialized = false;
  let preparation;
  let expectedOrigin = "";
  let resolveResult;
  let rejectResult;
  const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
  const cancelled = () => finish(_cancelled());
  function finish(error, value) {
    if (settled) return;
    settled = true;
    host.removeEventListener("message", onMessage);
    signal?.removeEventListener("abort", cancelled);
    host.clearInterval(closedTimer); host.clearTimeout(timeoutTimer);
    try { if (!popup.closed) popup.close(); } catch { /* Window may already be gone. */ }
    if (error) rejectResult(error); else resolveResult(value);
  }
  function onMessage(event) {
    if (settled || !preparation || event.source !== popup || event.origin !== expectedOrigin || !_record(event.data)) return;
    if (event.data.action === "Ready" && !initialized) {
      initialized = true;
      const message = { action: "Authenticate", payload: preparation.authentication_payload };
      try { popup.postMessage(message, expectedOrigin); onExchange(message); }
      catch { finish(new VgsAgenticAuthError("Could not initialize Mastercard verification.")); }
    } else if (initialized && ["Success", "Error"].includes(event.data.action)) {
      try {
        onExchange(event.data);
        if (event.data.action === "Error") throw new VgsAgenticAuthError("Mastercard verification failed.");
        finish(undefined, { raw: event.data.payload, assuranceData: readThreeDsResult(event.data.payload, preparation) });
      } catch (error) { finish(error); }
    }
  }
  host.addEventListener("message", onMessage);
  const closedTimer = host.setInterval(() => {
    if (popup.closed) finish(new VgsAgenticAuthError("The bank verification window was closed. You can try again."));
  }, 500);
  const timeoutTimer = host.setTimeout(() => finish(new VgsAgenticAuthError("Bank verification timed out.")), timeout);
  signal?.addEventListener("abort", cancelled, { once: true });
  if (signal?.aborted) cancelled();
  if (!settled) void (async () => {
    try {
      const prepared = await prepare();
      if (settled) return;
      const url = _authUiUrl(prepared.launch_uri, browserOrigin);
      preparation = prepared; expectedOrigin = url.origin;
      popup.location.replace(url.href);
    } catch (error) { finish(error); }
  })();
  return { result, cancel: cancelled };
}

/**
 * Create a hidden Visa VTS auth iframe and append it to a container.
 * Returns the iframe element once it has been added to the DOM.
 */
function _createIframe(container, origin, apiKey, preparationMode) {
  const src = `${origin}/vts-auth/authenticate?apiKey=${apiKey}&clientAppID=${CLIENT_APP_ID}`;
  const iframe = document.createElement("iframe");
  iframe.src = src;
  iframe.title = "Visa authentication";
  iframe.width = preparationMode ? "0" : VISA_IFRAME_WIDTH;
  iframe.height = preparationMode ? "0" : VISA_IFRAME_HEIGHT;
  iframe.style.display = "block";
  iframe.style.width = preparationMode ? "0" : "100%";
  iframe.style.maxWidth = `${VISA_IFRAME_WIDTH}px`;
  iframe.style.height = preparationMode ? "0" : `${VISA_IFRAME_HEIGHT}px`;
  iframe.style.border = "none";
  iframe.allow = `${preparationMode ? "payment *; " : ""}publickey-credentials-get *; publickey-credentials-create *`;
  container.appendChild(iframe);
  return iframe;
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

const STATE_PREPARED = "prepared";
const STATE_OTP_METHOD_PENDING = "otp_method_pending";
const STATE_OTP_PENDING = "otp_pending";
const STATE_READY = "ready";
const STATE_AUTHENTICATING = "authenticating";
const STATE_COMPLETE = "complete";
const STATE_DESTROYED = "destroyed";

class Session {
  /**
   * @param {object} config        VgsAgenticAuth config
   * @param {HTMLIFrameElement} iframeEl
   * @param {string} requestID     From AUTH_READY
   * @param {object} sessionContext From AUTH_SESSION_CREATED (Visa pass-through)
   * @param {object} browserData   From AUTH_SESSION_CREATED (Visa pass-through)
   * @param {string} dfpSessionID  From AUTH_SESSION_CREATED
   * @param {object} attestationResult  Response from /device-attestations
   */
  constructor(
    config,
    iframeEl,
    requestID,
    sessionContext,
    browserData,
    dfpSessionID,
    attestationResult,
    signal,
  ) {
    this._config = config;
    this._iframeEl = iframeEl;
    this._requestID = requestID;
    this._sessionContext = sessionContext;
    this._browserData = browserData;
    this._dfpSessionID = dfpSessionID;
    this._authContext = null;
    this._sessionClosed = false;
    this._signal = signal;
    this._raw = attestationResult;
    this._contextSnapshot = this._currentContext();
    this._pendingCancel = null;
    this._manualWebCallback = null;
    this._popup = null;
    this._challengeIframe = null;

    const attrs = attestationResult.data.attributes;

    // Server-driven flow selection: the attestation response tells us whether the
    // passkey ceremony is required for this tenant. Defaults to true when the field is
    // absent, so older backends and default tenants keep the full-FIDO behavior.
    this.needsPasskey = attrs.passkey_required !== false;

    if (config.preparationMode) {
      this._setPreparationResult(attrs);
      return;
    }

    if (
      attrs.status === "CHALLENGE" &&
      Array.isArray(attrs.stepUpRequest)
    ) {
      this._state = STATE_OTP_METHOD_PENDING;
      this.needsOtp = true;
      this.otpMethods = attrs.stepUpRequest;
    } else {
      this._state = STATE_READY;
      this.needsOtp = false;
      this.otpMethods = [];
      this._authContext = attrs.authenticationContext;
    }
  }

  /**
   * Browser context supplied by the Visa iframe for this session.
   * @type {{ipAddress?: string, userAgent?: string}}
   */
  get browserContext() {
    return { ipAddress: this._browserData?.ipAddress, userAgent: this._browserData?.userAgent };
  }

  /**
   * The library-managed iframe element.
   * Useful for showing/hiding during the FIDO ceremony (e.g. iframe.width = 300).
   * @type {HTMLIFrameElement}
   */
  get iframe() {
    return this._iframeEl;
  }

  /**
   * Request OTP delivery via the chosen method.
   *
   * Only callable when `needsOtp` is true. The integrator must pick one of
   * `session.otpMethods` (the list returned from device attestation) and pass
   * the full method object here.
   *
   * Re-callable: while OTP is pending, call this again to resend, or pass a
   * different method to switch channel (e.g. SMS → email).
   *
   * @param {object} method  One of `session.otpMethods` — must include `identifier`
   */
  async requestOtp(method) {
    this._guardState(
      [STATE_OTP_METHOD_PENDING, STATE_OTP_PENDING],
      "requestOtp",
    );

    if (!method || !method.identifier) {
      throw new VgsAgenticAuthError(
        "requestOtp requires a method object with an identifier (use one of session.otpMethods)",
      );
    }

    const known = this.otpMethods.some(
      (m) => m.identifier === method.identifier,
    );
    if (!known) {
      throw new VgsAgenticAuthError(
        "Unknown OTP method (not in session.otpMethods)",
      );
    }

    await this._config._request(
      "POST",
      `/agentic-tokens/${encodeURIComponent(this._config.tokenId)}/otp/${encodeURIComponent(method.identifier)}`,
      {
        data: {
          type: "otp_methods",
          attributes: { client_ref_id: this._config.clientRefId },
        },
      },
      { signal: this._signal },
    );

    this._state = STATE_OTP_PENDING;
  }

  /**
   * Submit an OTP code. Must be called after `requestOtp` has triggered delivery.
   * @param {string} code  The OTP code entered by the cardholder
   */
  async submitOtp(code) {
    this._guardState(STATE_OTP_PENDING, "submitOtp");

    if (!code || typeof code !== "string") {
      throw new VgsAgenticAuthError("OTP code must be a non-empty string");
    }

    const result = await this._config._request("POST", `/agentic-tokens/${encodeURIComponent(this._config.tokenId)}/otp`, {
      data: {
        type: "otp_submissions",
        attributes: {
          otp: code,
          client_ref_id: this._config.clientRefId,
          consumer_email: this._config.consumerEmail,
          session_context: this._sessionContext,
          browser_data: this._browserData,
        },
      },
    }, { signal: this._signal });

    const attrs = result?.data?.attributes;
    if (!attrs || (!this.needsPasskey && !["VALIDATED", "APPROVED", "AUTHENTICATED", "ACTIVE"].includes(attrs.status))
      || ["PENDING", "PENDING_STEP_UP", "REJECTED", "FAILED", "DECLINED", "EXPIRED"].includes(attrs.status)) {
      throw new VgsAgenticAuthError("OTP verification was not completed.");
    }
    this._raw = result;
    this._authContext = attrs.authenticationContext;
    this.needsOtp = false;
    this._state = STATE_READY;
  }

  /**
   * Continue user verification. Europe sessions separate registration from payment authentication.
   * @returns {Promise<Array|object>} PAYMENT assurance data or the next pending verification phase.
   */
  async authenticate() {
    if (this._config.preparationMode && this._state !== STATE_DESTROYED) {
      if (!this._config.getCheckoutContext) {
        throw _verificationError("preparation_continuation_unavailable", "Current checkout context is required to continue");
      }
      return this._continueEurope();
    }
    this._guardState(STATE_READY, "authenticate");

    // Passkey-exempt tenants skip the FIDO ceremony entirely. The backend supplies the
    // assuranceData waiver for these tenants, so we return an empty array — safe to send
    // as-is. Calling authenticate() here stays valid so existing integrations that always
    // call it keep working without code changes.
    if (!this.needsPasskey) {
      this._closeSession();
      this._state = STATE_COMPLETE;
      return [];
    }

    if (!this._authContext) {
      throw new VgsAgenticAuthError(
        "No authenticationContext available. Was attestation successful?",
      );
    }

    this._state = STATE_AUTHENTICATING;

    // Start listening before sending the command to avoid race
    const authCompletePromise = _waitForIframeMessage(
      this._config._iframeOrigin,
      "AUTH_COMPLETE",
      this._config.timeout,
      { signal: this._signal, source: () => this._iframeEl.contentWindow },
    );

    _sendIframeCommand(
      this._iframeEl,
      this._config._iframeOrigin,
      this._requestID,
      {
        type: "AUTHENTICATE",
        authenticationContext: this._authContext,
      },
    );

    const data = await authCompletePromise;
    if (!data.assuranceData || typeof data.assuranceData.fidoBlob !== "string" || !data.assuranceData.fidoBlob) {
      throw new VgsAgenticAuthError("Visa did not return an authentication proof.");
    }
    this._raw = data;

    // Close the iframe session
    this._closeSession();

    const assuranceData = _transformAssuranceData(
      data.assuranceData,
      this._dfpSessionID,
    );

    this._state = STATE_COMPLETE;
    return assuranceData;
  }

  /**
   * Clean up the session. Closes the iframe auth session and removes the
   * iframe from the DOM. Safe to call multiple times.
   */
  destroy() {
    if (this._state === STATE_DESTROYED) return;
    if (this._pendingCancel) this._pendingCancel();
    this._manualWebCallback = null;
    if (this._popup && !this._popup.closed) this._popup.close();
    this._challengeIframe?.remove();
    this._challengeIframe = null;
    this._closeSession();
    try {
      this._iframeEl.remove();
    } catch {
      /* ignore */
    }
    this._state = STATE_DESTROYED;
  }

  // -- internal --

  _currentContext() {
    return JSON.stringify([
      this._config.tokenId, this._config.clientRefId, this._config.consumerEmail,
      this._config.checkoutContext, this._config.authenticationAmount,
      this._config.currencyCode, this._config.merchantName, this._config.merchantUrl, this._config.consumerLocale, this._config.callbackUrl, this._config.threeDsPresentation,
      this._config.apiBase, this._config._iframeOrigin,
      this._requestID, this._sessionContext, this._browserData, this._dfpSessionID,
      this._authContext, this.webChallenge,
    ]);
  }

  _assertCurrent() {
    if (this._state === STATE_DESTROYED) throw _verificationError("verification_cancelled", "Session has been destroyed");
    if (typeof this._config.checkoutContext !== "string" || !this._config.checkoutContext ||
        typeof this._config.getCheckoutContext !== "function") {
      throw _verificationError("checkout_context_required", "Current checkout context is required for verification");
    }
    if (this._config.getCheckoutContext() !== this._config.checkoutContext || this._currentContext() !== this._contextSnapshot) {
      throw _verificationError("checkout_context_changed", "Checkout context changed. Start a new session");
    }
  }

  // Local sandbox recovery while the allowlisted callback host has no page.
  submitSandboxCallbackUrl(value) {
    _localOrigin(window.location.origin);
    const pending = this._manualWebCallback;
    if (!pending || this._state !== STATE_AUTHENTICATING) {
      throw _verificationError("verification_not_pending", "Open 3DS verification before entering its return URL");
    }
    let returned;
    try { returned = new URL(value); } catch {
      throw _verificationError("invalid_callback", "Enter the complete Visa return URL");
    }
    const expected = pending.callback;
    if (returned.origin !== expected.origin || returned.pathname !== expected.pathname || returned.hash ||
        returned.username || returned.password ||
        [...returned.searchParams.keys()].some((key) => !["attempt_id", "frontend_origin", "stepupresponse", "stepupauthcode"].includes(key)) ||
        ["attempt_id", "frontend_origin", "stepupresponse", "stepupauthcode"].some((key) => returned.searchParams.getAll(key).length > 1) ||
        returned.searchParams.get("attempt_id") !== pending.attempt ||
        returned.searchParams.get("frontend_origin") !== window.location.origin) {
      throw _verificationError("invalid_callback", "Return URL does not match this verification attempt");
    }
    const result = returned.searchParams.get("stepupresponse")?.toLowerCase();
    if (!["approved", "declined", "failure"].includes(result)) {
      throw _verificationError("invalid_callback", "Return URL has no valid verification result");
    }
    pending.deliver({ attempt_id: pending.attempt, stepupresponse: result,
      ...(returned.searchParams.has("stepupauthcode") ? { stepupauthcode: returned.searchParams.get("stepupauthcode") } : {}) });
  }

  async _continueEurope() {
    this._guardState(STATE_PREPARED, "authenticate");
    this._assertCurrent();
    const phase = this.preparationState;
    if (!["web_challenge_pending", "registration_ready", "authentication_ready", "awaiting_payment"].includes(phase)) {
      throw _verificationError("unsupported_context", "Visa did not return a supported verification context");
    }
    this._state = STATE_AUTHENTICATING;
    try {
      if (phase === "web_challenge_pending") return await this._verifyWebChallenge();
      if (phase === "registration_ready") {
        await this._runEuropeCeremony(false);
        if (this._config.registrationOnly) {
          this._state = STATE_COMPLETE;
          this.preparationState = "registration_complete";
          this._closeSession();
          return { status: "registration_complete" };
        }
        const attrs = await this._continuationOptions("registration_complete", "AUTHENTICATE", "PAYMENT");
        this._setPreparationResult(attrs);
        if (this.preparationState !== "authentication_ready") {
          throw _verificationError("unsupported_context", "Visa did not return PAYMENT authentication context");
        }
        this.preparationState = "awaiting_payment";
        return { status: "awaiting_payment" };
      }
      const completed = await this._runEuropeCeremony(true);
      const raw = completed.assuranceData;
      const identifier = raw?.identifier ?? this._authContext.identifier;
      if (!raw?.fidoBlob || !identifier) throw _verificationError("payment_evidence_unavailable", "Visa returned no PAYMENT evidence");
      const assurance = _transformAssuranceData({ ...raw, identifier }, this._dfpSessionID);
      assurance[0].verificationEntity = "10";
      this._state = STATE_COMPLETE;
      this.preparationState = "complete";
      this._closeSession();
      return assurance;
    } catch (error) {
      if (this._state !== STATE_DESTROYED) this._state = "failed";
      this.preparationState = "failed";
      throw error;
    } finally {
      this._pendingCancel = null;
      this._manualWebCallback = null;
      const keepForHar = phase === "web_challenge_pending" && this._config.keepThreeDsPopupOpen;
      if (this._popup && !this._popup.closed && !keepForHar) this._popup.close();
      this._popup = null;
      this._challengeIframe?.remove();
      this._challengeIframe = null;
      this._iframeEl.width = "0";
      this._iframeEl.height = "0";
      this._iframeEl.style.width = "0";
      this._iframeEl.style.height = "0";
    }
  }

  _prepareHarPopup(source, cancel) {
    const popup = this._popup;
    const doc = popup.document;
    doc.title = "Visa 3DS — prepare popup HAR";
    doc.body.style.cssText = "font:16px system-ui;padding:24px;line-height:1.5";
    const heading = doc.createElement("h1");
    heading.textContent = "Record the POPUP HAR";
    const instructions = doc.createElement("p");
    instructions.textContent = "Before continuing: open DevTools in THIS popup, select Network, enable Keep log / Preserve log, and check that recording is on.";
    const exportHelp = doc.createElement("p");
    exportHelp.textContent = "Complete 3DS after clicking Continue. When this popup reaches the VGS callback page, export all Network requests with sensitive data as visa-eu-3ds-popup.har. Do not clear the log. Export the main demo tab separately as visa-eu-device-binding-main.har after it shows 3DS completed.";
    const button = doc.createElement("button");
    button.textContent = "Continue to Visa 3DS";
    button.style.cssText = "font:inherit;padding:10px 16px;cursor:pointer";
    const navigate = () => {
      try {
        this._assertCurrent();
        button.disabled = true;
        popup.location.href = source;
      } catch { cancel(); }
    };
    button.addEventListener("click", navigate, { once: true });
    doc.body.replaceChildren(heading, instructions, exportHelp, button);
    return () => {
      button.removeEventListener("click", navigate);
      button.disabled = true;
    };
  }

  async _verifyWebChallenge() {
    const embedded = this._config.threeDsPresentation === "iframe";
    const callback = embedded ? null : _callbackAddress(this._config.callbackUrl, this._config._mock);
    const issuerMessage = embedded || (!this._config._mock && callback.origin === window.location.origin
      && ["localhost", "127.0.0.1", "[::1]"].includes(callback.hostname));
    const source = new URL(this.webChallenge.source);
    if (source.protocol !== "https:" || source.username || source.password) {
      throw _verificationError("unsupported_context", "Visa returned an unsupported challenge URL");
    }
    if (this._config._mock) _localOrigin(source.origin);
    const attempt = crypto.randomUUID();
    if (issuerMessage) source.searchParams.set("wpcallback", "postmessage");
    else {
      callback.searchParams.set("attempt_id", attempt);
      callback.searchParams.set("frontend_origin", window.location.origin);
      source.searchParams.set("wpcallback", callback.href);
    }
    let target;
    if (embedded) {
      this._challengeIframe = document.createElement("iframe");
      this._challengeIframe.title = "Visa 3DS verification";
      this._challengeIframe.allow = "payment *; publickey-credentials-get *; publickey-credentials-create *";
      this._challengeIframe.style.cssText = "display:block;width:100%;max-width:500px;height:650px;border:0";
      (this._iframeEl.parentElement || document.body).appendChild(this._challengeIframe);
      target = this._challengeIframe.contentWindow;
    } else {
      this._popup = window.open("about:blank", "_blank", "popup,width=500,height=650");
      if (!this._popup) throw _verificationError("popup_blocked", "Allow popups to continue verification");
      if (this._config.beforePopupNavigate) await this._config.beforePopupNavigate(this._popup);
      this._assertCurrent();
      target = this._popup;
    }
    const wait = _browserWait({ source: target, origin: issuerMessage ? _issuerChallengeOrigin(source) : callback.origin, type: "vgs:3ds-result",
      timeout: this._config.verificationTimeout, assertCurrent: () => this._assertCurrent(), checkClosed: !embedded,
      ...(issuerMessage ? { parseData: _issuerChallengeResult, allowDescendantSource: true } : {}) });
    this._pendingCancel = wait.cancel;
    if (!issuerMessage && ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)) {
      this._manualWebCallback = { callback, attempt, deliver: wait.deliverManual };
    }
    // The callback attempt is local correlation data. It contains no card or Visa session data.
    let clearHarLaunch;
    let result;
    try {
      if (embedded) this._challengeIframe.src = source.href;
      else if (this._config.keepThreeDsPopupOpen) clearHarLaunch = this._prepareHarPopup(source.href, wait.cancel);
      else this._popup.location.href = source.href;
      result = await wait.promise;
    } finally {
      clearHarLaunch?.();
      this._pendingCancel = null;
    }
    if (!issuerMessage && result.attempt_id !== attempt) throw _verificationError("callback_attempt_mismatch", "Verification attempt does not match");
    if (result.stepupresponse === "declined") throw _verificationError("verification_declined", "Issuer declined verification");
    if (result.stepupresponse === "failure") throw _verificationError("verification_failed", "Issuer verification failed");
    if (result.stepupresponse !== "approved") throw _verificationError("invalid_callback", "Invalid verification result");
    if (result.stepupauthcode != null && (typeof result.stepupauthcode !== "string" || !result.stepupauthcode)) {
      throw _verificationError("invalid_callback", "Invalid issuer authentication code");
    }
    const attrs = await this._continuationOptions("web_challenge", "REGISTER", "DEVICE_BINDING", result.stepupauthcode);
    this._setPreparationResult(attrs);
    if (this.preparationState !== "registration_ready") throw _verificationError("unsupported_context", "Visa did not return REGISTER context");
    return { status: "registration_ready" };
  }

  async _continuationOptions(continuation, authType, reasonCode, issuerAuthCode) {
    this._assertCurrent();
    const result = await this._config._request("POST",
      `/agentic-tokens/${this._config.tokenId}/device-attestations`, {
        data: { type: "device_attestations", attributes: {
          browserData: this._browserData, sessionContext: this._sessionContext,
          client_ref_id: this._config.clientRefId, consumer_email: this._config.consumerEmail,
          preparation: true, continuation, auth_type: authType, reason_code: reasonCode,
          ...(issuerAuthCode ? { issuer_auth_code: issuerAuthCode } : {}),
          ...(this._config.authenticationAmount != null ? { authentication_amount: this._config.authenticationAmount } : {}),
          ...(this._config.currencyCode != null ? { currency_code: this._config.currencyCode } : {}),
          ...(this._config.merchantName ? { merchant_name: this._config.merchantName } : {}),
          ...(this._config.merchantUrl ? { merchant_url: this._config.merchantUrl } : {}),
          consumer_locale: this._config.consumerLocale,
        } },
      }, { signal: this._signal, browserPresentation: continuation === "web_challenge" ? this._config.threeDsPresentation : undefined });
    this._assertCurrent();
    return result.data.attributes;
  }

  async _runEuropeCeremony(payment) {
    this._assertCurrent();
    if (this._authContext?.action !== (payment ? "AUTHENTICATE" : "REGISTER")) {
      throw _verificationError("unsupported_context", "Visa verification phase does not match");
    }
    let target = this._iframeEl.contentWindow;
    let requestID = this._requestID;
    if (payment) {
      this._popup = window.open("about:blank", "_blank", "popup,width=400,height=480");
      if (!this._popup) throw _verificationError("popup_blocked", "Allow popups to authenticate payment");
      if (this._config.beforePopupNavigate) await this._config.beforePopupNavigate(this._popup);
      this._assertCurrent();
      const ready = _browserWait({ source: this._popup, origin: this._config._iframeOrigin, type: "AUTH_READY",
        timeout: this._config.timeout, assertCurrent: () => this._assertCurrent(), checkClosed: true });
      this._pendingCancel = ready.cancel;
      this._popup.location.href = this._iframeEl.src;
      requestID = (await ready.promise).requestID;
      if (typeof requestID !== "string" || !requestID) throw _verificationError("unsupported_context", "Missing popup requestID");
      target = this._popup;
    } else {
      this._iframeEl.width = "350";
      this._iframeEl.height = "450";
      this._iframeEl.style.width = "350px";
      this._iframeEl.style.height = "450px";
    }
    const complete = _browserWait({ source: target, origin: this._config._iframeOrigin, type: "AUTH_COMPLETE", requestID,
      timeout: this._config.verificationTimeout, assertCurrent: () => this._assertCurrent(), checkClosed: payment });
    this._pendingCancel = complete.cancel;
    target.postMessage({ requestID, version: "1", contentType: "application/json", type: "AUTHENTICATE",
      authenticationContext: this._authContext }, this._config._iframeOrigin);
    const result = await complete.promise;
    this._assertCurrent();
    if (result.result !== "COMPLETE") throw _verificationError("verification_incomplete", "Visa verification did not complete");
    return result;
  }

  _setPreparationResult(attrs) {
    this._state = STATE_PREPARED;
    this.needsOtp = false;
    this.otpMethods = [];
    this._authContext = attrs.authenticationContext;
    this.authenticationAction = this._authContext?.action || null;
    this.needsWebChallenge = false;
    this.webChallenge = null;
    if (attrs.status === "CHALLENGE" || attrs.result === "CHALLENGE") {
      const methods = Array.isArray(attrs.stepUpRequest) ? attrs.stepUpRequest : [];
      this.webChallenge = methods.find(
        (method) => method.method === "APP-TO-APP" && method.platformType === "WEB",
      ) || null;
      this.needsWebChallenge = this.webChallenge !== null;
      this.otpMethods = methods.filter(
        (method) => ["OTPSMS", "OTPEMAIL", "OTPONLINEBANKING"].includes(method.method),
      );
      this.needsOtp = !this.needsWebChallenge && this.otpMethods.length > 0;
      this.preparationState = this.needsWebChallenge ? "web_challenge_pending"
        : this.needsOtp ? "otp_challenge_pending" : "unsupported_challenge";
    } else {
      const completeContext = ["endpoint", "identifier", "payload"].every(
        (field) => typeof this._authContext?.[field] === "string" && this._authContext[field].length > 0,
      );
      this.preparationState = !completeContext ? "unsupported_context"
        : this.authenticationAction === "AUTHENTICATE" ? "authentication_ready"
        : this.authenticationAction === "REGISTER" ? "registration_ready" : "unsupported_context";
    }
    this._contextSnapshot = this._currentContext();
  }

  _guardState(expected, method) {
    if (this._state === STATE_DESTROYED) {
      throw new VgsAgenticAuthError("Session has been destroyed");
    }
    const allowed = Array.isArray(expected) ? expected : [expected];
    if (!allowed.includes(this._state)) {
      throw new VgsAgenticAuthError(
        `Cannot call ${method}() in state "${this._state}" (expected ${allowed.map((s) => `"${s}"`).join(" or ")})`,
      );
    }
  }

  _closeSession() {
    if (this._sessionClosed) return;
    try {
      _sendIframeCommand(
        this._iframeEl,
        this._config._iframeOrigin,
        this._requestID,
        { type: "CLOSE_AUTH_SESSION" },
      );
    } catch {
      // iframe may already be gone — ignore
    }
    this._sessionClosed = true;
  }
}

// ---------------------------------------------------------------------------
// VgsAgenticAuth
// ---------------------------------------------------------------------------

class VgsAgenticAuth {
  /**
   * @param {object} options
   * @param {string} options.tokenId       Provisioned token ID from card enrollment
   * @param {string} options.environment   "sandbox" or "live"
   * @param {string} [options.consumerEmail] Consumer email address (required for Visa)
   * @param {string} [options.accessToken] Bearer token for API authentication
   * @param {string} [options.clientRefId] Unique trace ID (auto-generated if omitted)
   * @param {string} [options.preparationMode] Use "vic-v2-europe" to stop before user verification.
   * @param {boolean} [options.registrationOnly] Finish after registration. Authenticate a purchase in a separate session.
   * @param {string} [options.authenticationAmount] Amount in major currency units for verification.
   * @param {string} [options.currencyCode] Currency code for the current purchase.
   * @param {string} [options.merchantName] Merchant name for verification.
   * @param {string} [options.merchantUrl] HTTPS merchant application URL for verification.
   * @param {string} [options.consumerLocale] Consumer language and country, such as en_US.
   * @param {function(Window): Promise<void>} [options.beforePopupNavigate] Prepare each blank popup before verification starts.
   * @param {string} [options.threeDsPresentation] Device-binding 3DS uses "popup" (default) or "iframe".
   * @param {string} [options.callbackUrl] HTTPS return page for browser verification.
   * @param {string} [options.checkoutContext] Current buyer, card, and checkout key.
   * @param {Function} [options.getCheckoutContext] Read the current checkout key before continuation.
   * @param {string} [options.mockVppOrigin] Exact loopback provider origin for local simulation.
   * @param {string} [options.mockApiBase] Exact loopback API origin for local simulation.
   * @param {string} [options.localApiBase] Same-origin local API proxy URL.
   * @param {string} [options.apiBase] API base URL override.
   * @param {Function} [options.request] Authenticated API transport.
   * @param {number} [options.verificationTimeout] Browser verification timeout in milliseconds.
   * @param {number} [options.timeout] Timeout in ms for iframe setup and browser verification.
   * Europe verification has no default time limit. Iframe setup and legacy verification default to 30000 ms.
   */
  constructor({ tokenId, environment, consumerEmail, accessToken, clientRefId, timeout,
                authenticationAmount, currencyCode, merchantName, merchantUrl, consumerLocale = "en_US", preparationMode,
                mockVppOrigin, mockApiBase, localApiBase, callbackUrl, threeDsPresentation = "popup", checkoutContext, getCheckoutContext, startDeviceBinding = false, registrationOnly = false, keepThreeDsPopupOpen = false, beforePopupNavigate, apiBase, request, verificationTimeout } = {}) {
    if (!tokenId) throw new VgsAgenticAuthError("tokenId is required");
    if (!environment) throw new VgsAgenticAuthError("environment is required");
    if (!consumerEmail && !clientRefId?.startsWith("vgs:ms:")) {
      throw new VgsAgenticAuthError("consumerEmail is required for Visa verification");
    }

    const env = ENVIRONMENTS[environment];
    if (!env) {
      throw new VgsAgenticAuthError(
        `Unknown environment "${environment}". Use "sandbox" or "live".`,
      );
    }

    if (preparationMode !== undefined && preparationMode !== "vic-v2-europe") {
      throw new VgsAgenticAuthError("Unknown preparationMode");
    }
    if (startDeviceBinding && preparationMode !== "vic-v2-europe") {
      throw new VgsAgenticAuthError("New device binding requires Europe preparation");
    }
    if (typeof registrationOnly !== "boolean" || (registrationOnly && preparationMode !== "vic-v2-europe")) {
      throw new VgsAgenticAuthError("Registration-only sessions require Europe preparation and a boolean option");
    }
    this.keepThreeDsPopupOpen = keepThreeDsPopupOpen === true && environment !== "live" && preparationMode === "vic-v2-europe";
    this.registrationOnly = registrationOnly;
    if (localApiBase !== undefined && (!["local", "live"].includes(environment) || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(window.location.origin).hostname) || mockVppOrigin !== undefined || mockApiBase !== undefined
        || ![`${window.location.origin}/api/visa-local`, `${window.location.origin}/api/visa-eu-local`].includes(localApiBase))) {
      throw new VgsAgenticAuthError("localApiBase requires a loopback page, local or live environment, and a supported same-origin local proxy URL without mock options");
    }
    this.startDeviceBinding = startDeviceBinding;
    this.preparationMode = preparationMode || null;
    if (mockVppOrigin !== undefined || mockApiBase !== undefined) {
      if (environment !== "local" || !mockVppOrigin) {
        throw new VgsAgenticAuthError("Mock origins require the local environment and mockVppOrigin");
      }
      _localOrigin(window.location.origin);
      _localOrigin(mockVppOrigin);
      _localOrigin(mockApiBase === undefined ? env.apiBase : mockApiBase);
    }

    if (!["popup", "iframe"].includes(threeDsPresentation)) {
      throw new VgsAgenticAuthError("Unknown 3DS presentation");
    }
    if (beforePopupNavigate !== undefined && typeof beforePopupNavigate !== "function") {
      throw new VgsAgenticAuthError("beforePopupNavigate must be a function");
    }
    this.beforePopupNavigate = beforePopupNavigate;
    this.threeDsPresentation = threeDsPresentation;
    this.callbackUrl = callbackUrl;
    this.checkoutContext = checkoutContext;
    this.getCheckoutContext = getCheckoutContext;
    this._mock = Boolean(mockVppOrigin);
    this.tokenId = tokenId;
    this.consumerEmail = consumerEmail;
    this.apiBase = localApiBase || mockApiBase || apiBase || env.apiBase;
    this._transport = request;
    this._verificationActive = false;
    this.accessToken = accessToken || null;
    this.clientRefId = clientRefId || crypto.randomUUID();
    this.timeout = timeout ?? 30_000;
    this.verificationTimeout = verificationTimeout ?? (this.preparationMode ? timeout : 600_000);
    this._iframeOrigin = mockVppOrigin || env.iframeOrigin;
    this._apiKey = env.apiKey;
    this.authenticationAmount = this.preparationMode ? authenticationAmount : authenticationAmount || "100";
    this.currencyCode = this.preparationMode ? currencyCode : currencyCode || "840";
    this.merchantName = merchantName || null;
    this.merchantUrl = merchantUrl || null;
    this.consumerLocale = consumerLocale;
  }

  _request(method, path, body, options = {}) {
    if (options.signal?.aborted) return Promise.reject(_cancelled());
    const request = this._transport
      ? this._transport(method, path, body, options)
      : _requestJson(this.apiBase, method, path, body, this.accessToken, options);
    return _withAbort(request, options.signal);
  }

  /**
   * Verify the cardholder with one API for Visa iframe/FIDO and Mastercard popup 3DS.
   * Pass the selected lookup method for Mastercard. Visa OTP UI belongs in onChallenge(session).
   * Returns { status: "verified", assuranceData, raw }; proof stays provider-native.
   * Call directly from a click handler; an optional AbortSignal cancels and cleans up.
   * Existing startSession()/Session methods remain available for step-by-step clients.
   * @param {object} [options]
   * @param {HTMLElement} [options.container] Container for the Visa iframe
   * @param {object} [options.session] Existing Visa Session for step-by-step integrations
   * @param {object} [options.method] Selected 3DS method returned by lookup
   * @param {Function} [options.onSession] Called when the Visa session is available
   * @param {Function} [options.onChallenge] Async callback to request and submit the issuer OTP
   * @param {AbortSignal} [options.signal] Cancels the current verification
   * @param {object} [options.browser] Optional browser verification inputs
   * @param {Function} [options.onExchange] Optional protocol event observer
   */
  async verify({ container, session, method, onSession, onChallenge, signal, browser = {}, onExchange } = {}) {
    if (this._verificationActive) throw new VgsAgenticAuthError("Verification is already running.");
    if (session && session._config !== this) throw new VgsAgenticAuthError("The session belongs to another verification flow.");
    signal ??= session?._signal;
    if (signal?.aborted) throw _cancelled();
    this._verificationActive = true;
    let current = session;
    const aborted = () => current?.destroy();
    signal?.addEventListener("abort", aborted, { once: true });
    try {
      if (this.clientRefId.startsWith("vgs:ms:") || method?.method === "3DS") {
        if (!this.clientRefId.startsWith("vgs:ms:") || method?.method !== "3DS"
          || typeof method.identifier !== "string" || !method.identifier) {
          throw new VgsAgenticAuthError("Choose a 3DS method from lookup and use the enrollment client_ref_id.");
        }
        const origin = window.location.origin;
        const popup = launchThreeDs(window, async () => {
          const body = await this._request("POST",
            `/agentic-tokens/${encodeURIComponent(this.tokenId)}/otp/${encodeURIComponent(method.identifier)}`, {
              data: { type: "otp_methods", attributes: {
                ...browser,
                client_ref_id: this.clientRefId,
                browser_origin: origin,
                dpa_locale: browser.dpa_locale ?? (/^[a-z]{2}[-_][a-z]{2}$/i.test(navigator.language)
                  ? navigator.language.replace("-", "_") : "en_US"),
              } },
            }, { signal });
          return readAuthenticationUiPreparation(body, this.tokenId, method.identifier, origin);
        }, origin, onExchange, { signal, timeout: this.verificationTimeout });
        return { status: "verified", ...await popup.result };
      }
      current ??= await this.startSession(container, { signal });
      current._signal = signal;
      if (signal?.aborted) throw _cancelled();
      // The unified entry point owns presentation; legacy startSession() keeps its sizing contract.
      if (current.needsPasskey) {
        current.iframe.title = "Cardholder verification";
        current.iframe.width = "390";
        current.iframe.height = "400";
        Object.assign(current.iframe.style, { display: "block", width: "100%", maxWidth: "390px", height: "400px" });
      } else {
        current.iframe.style.display = "none";
      }
      onSession?.(current);
      if (current.needsOtp) {
        if (!onChallenge) throw new VgsAgenticAuthError("Provide onChallenge(session) to collect the issuer OTP.");
        await _withAbort(Promise.resolve(onChallenge(current)), signal);
      }
      const assuranceData = await _withAbort(current.authenticate(), signal);
      return { status: "verified", assuranceData, raw: current._raw };
    } finally {
      signal?.removeEventListener("abort", aborted);
      current?.destroy();
      this._verificationActive = false;
    }
  }

  /**
   * Start a device binding session.
   *
   * Creates the Visa iframe, waits for it to be ready, creates an auth session,
   * calls /device-attestations, and returns a Session object.
   *
   * The iframe is appended to `container` (defaults to document.body).
   * Access it via `session.iframe` to show/hide during the FIDO ceremony.
   *
   * @param {HTMLElement} [container=document.body]  Element to append the iframe to
   * @returns {Promise<Session>}
   */
  async startSession(container, { signal } = {}) {
    container = container || document.body;
    if (signal?.aborted) throw _cancelled();
    let iframeEl;

    // Listen for AUTH_READY before the iframe loads.
    const readyPromise = _waitForIframeMessage(
      this._iframeOrigin,
      "AUTH_READY",
      this.timeout,
      { signal, source: () => iframeEl?.contentWindow },
    );

    iframeEl = _createIframe(container, this._iframeOrigin, this._apiKey, this.preparationMode);

    let requestID;
    try {
      const readyData = await readyPromise;
      requestID = readyData.requestID;
      if (this.preparationMode && (typeof requestID !== "string" || !requestID)) {
        throw new VgsAgenticAuthError("Missing browser session requestID");
      }
    } catch (err) {
      iframeEl.remove();
      throw err;
    }

    let sessionData;
    try {
      const sessionPromise = _waitForIframeMessage(
        this._iframeOrigin,
        "AUTH_SESSION_CREATED",
        this.timeout,
        { signal, source: () => iframeEl.contentWindow, ...(this.preparationMode ? { requestID } : {}) },
      );
      _sendIframeCommand(iframeEl, this._iframeOrigin, requestID, {
        type: "CREATE_AUTH_SESSION",
        ...(this.preparationMode ? { client: { id: this._apiKey } } : {}),
      });
      sessionData = await sessionPromise;
      if (this.preparationMode && (
        sessionData.result !== "COMPLETE" || !sessionData.sessionContext?.secureToken ||
        !sessionData.browserData || !sessionData.dfpSessionID
      )) {
        throw new VgsAgenticAuthError("Incomplete browser session context");
      }
    } catch (err) {
      try {
        _sendIframeCommand(iframeEl, this._iframeOrigin, requestID, {
          type: "CLOSE_AUTH_SESSION",
        });
      } catch {
        /* ignore */
      }
      iframeEl.remove();
      throw err;
    }

    const { sessionContext, browserData, dfpSessionID } = sessionData;

    // Call device attestation API
    let attestationResult;
    try {
      attestationResult = await this._request(
        "POST",
        `/agentic-tokens/${encodeURIComponent(this.tokenId)}/device-attestations`,
        {
          data: {
            type: "device_attestations",
            attributes: {
              browserData,
              sessionContext,
              client_ref_id: this.clientRefId,
              consumer_email: this.consumerEmail,
              auth_type: "AUTHENTICATE",
              reason_code: "PAYMENT",
              ...(this.preparationMode ? { preparation: true, consumer_locale: this.consumerLocale, ...(this.startDeviceBinding ? { start_device_binding: true } : {}) } : {}),
              ...(this.authenticationAmount != null ? { authentication_amount: this.authenticationAmount } : {}),
              ...(this.currencyCode != null ? { currency_code: this.currencyCode } : {}),
              ...(this.merchantName ? { merchant_name: this.merchantName } : {}),
              ...(this.preparationMode && this.merchantUrl ? { merchant_url: this.merchantUrl } : {}),
            },
          },
        },
        { signal },
      );
    } catch (err) {
      try {
        _sendIframeCommand(iframeEl, this._iframeOrigin, requestID, {
          type: "CLOSE_AUTH_SESSION",
        });
      } catch {
        /* ignore */
      }
      iframeEl.remove();
      throw err;
    }

    const session = new Session(
      this,
      iframeEl,
      requestID,
      sessionContext,
      browserData,
      dfpSessionID || "",
      attestationResult,
      signal,
    );

    return session;
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

export { VgsAgenticAuth, VgsAgenticAuthError, launchThreeDs, readAuthenticationUiPreparation, readThreeDsResult };
