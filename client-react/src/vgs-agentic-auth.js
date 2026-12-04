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
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_VERIFICATION_TIMEOUT_MS = 600_000;
const POPUP_CLOSED_POLL_INTERVAL_MS = 500;
const BROWSER_STATE_POLL_INTERVAL_MS = 100;

// ---------------------------------------------------------------------------
// Error
// ---------------------------------------------------------------------------

class VgsAgenticAuthError extends Error {
  /**
   * @param {string} message
   * @param {object} [opts]
   * @param {number} [opts.status]  HTTP status (when error originates from API)
   * @param {string} [opts.code]    Machine-readable error code from API
   * @param {object} [opts.body] Original API error response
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
  const promise = new Promise((resolve, reject) => {
    let timer;
    let poll;
    const cleanup = () => {
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener("message", handler);
    };
    const fail = (error) => { cleanup(); reject(error); };
    cancel = () => fail(_verificationError("verification_cancelled", "Verification was cancelled"));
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
    }, BROWSER_STATE_POLL_INTERVAL_MS);
  });
  return { promise, cancel };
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

async function _requestJson(apiBase, method, path, body, accessToken, { signal, headers: extraHeaders } = {}) {
  const url = `${apiBase}${path}`;
  const headers = { "Content-Type": "application/vnd.api+json", ...extraHeaders };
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
function _waitForIframeMessage(origin, expectedType, timeoutMs, { signal, source, requestID, allowMissingRequestID = false } = {}) {
  return new Promise((resolve, reject) => {
    let timer;
    if (signal?.aborted) { reject(_cancelled()); return; }

    function aborted() { cleanup(); reject(_cancelled()); }
    function handler(event) {
      if (event.origin !== origin || (source && event.source !== source())) return;
      if (requestID && event.data?.requestID !== requestID
        && !(allowMissingRequestID && event.data?.requestID == null)) return;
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

function _verificationUrl(value, message, code) {
  try { return new URL(value); }
  catch { throw new VgsAgenticAuthError(message, { code }); }
}

function _openVerificationPopup(host, features, message, code) {
  let popup;
  try { popup = host.open("about:blank", "_blank", features); }
  catch { throw new VgsAgenticAuthError(message, { code }); }
  if (!popup) throw new VgsAgenticAuthError(message, { code });
  return popup;
}

function _authUiUrl(value, browserOrigin) {
  const url = _verificationUrl(value, "The API did not return a trusted Mastercard verification URL.");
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
function launchThreeDs(host, prepare, browserOrigin, onExchange = () => {}, { signal, timeout = DEFAULT_VERIFICATION_TIMEOUT_MS } = {}) {
  if (signal?.aborted) throw _cancelled();
  const popup = _openVerificationPopup(host, "popup,width=480,height=720",
    "Allow popups for this site to open bank verification.");
  let closedTimer;
  let timeoutTimer;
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
  closedTimer = host.setInterval(() => {
    if (popup.closed) finish(new VgsAgenticAuthError("The bank verification window was closed. You can try again."));
  }, POPUP_CLOSED_POLL_INTERVAL_MS);
  timeoutTimer = host.setTimeout(() => finish(new VgsAgenticAuthError("Bank verification timed out.")), timeout);
  if (settled) {
    host.clearInterval(closedTimer);
    host.clearTimeout(timeoutTimer);
  } else {
    signal?.addEventListener("abort", cancelled, { once: true });
    if (signal?.aborted) cancelled();
  }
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
function _createIframe(container, origin, apiKey) {
  const src = `${origin}/vts-auth/authenticate?apiKey=${apiKey}&clientAppID=${CLIENT_APP_ID}`;
  const iframe = document.createElement("iframe");
  iframe.src = src;
  iframe.width = "0";
  iframe.height = "0";
  iframe.style.border = "none";
  iframe.allow = "publickey-credentials-get *; publickey-credentials-create *";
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
    this._controller = new AbortController();
    this._signal = this._controller.signal;
    this._externalSignal = undefined;
    this._abortHandler = () => this.destroy();
    this._raw = attestationResult;
    this._europe = attestationResult.data.attributes.preparation === true;
    this._contextSnapshot = this._europe ? this._currentContext() : null;
    this._pendingCancel = null;
    this._popup = null;
    this._challengeIframe = null;

    const attrs = attestationResult.data.attributes;

    // Server-driven flow selection: the attestation response tells us whether the
    // passkey ceremony is required for this tenant. Defaults to true when the field is
    // absent, so older backends and default tenants keep the full-FIDO behavior.
    this.needsPasskey = attrs.passkey_required !== false;

    if (this._europe) {
      config._validateEuropeOptions();
      this._iframeEl.allow = "payment *; publickey-credentials-get *; publickey-credentials-create *";
      this._setPreparationResult(attrs);
      this._setSignal(signal);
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
    this._setSignal(signal);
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

    const result = await this._submitOtpCode(code);
    const attrs = result?.data?.attributes;
    if (!attrs || (!this.needsPasskey && !["VALIDATED", "APPROVED", "AUTHENTICATED", "ACTIVE"].includes(attrs.status))
      || ["PENDING", "PENDING_STEP_UP", "REJECTED", "FAILED", "DECLINED", "EXPIRED"].includes(attrs.status)) {
      throw new VgsAgenticAuthError("OTP verification was not completed.");
    }
    this._raw = result;
    this.needsOtp = false;
    this._authContext = attrs.authenticationContext;
    this._state = STATE_READY;
  }

  /**
   * Continue user verification. Europe sessions separate registration from payment authentication.
   * @returns {Promise<Array|object>} PAYMENT assurance data or the next pending verification phase.
   */
  async authenticate() {
    if (this._europe && this._state !== STATE_DESTROYED) {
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
    this._state = STATE_DESTROYED;
    this._externalSignal?.removeEventListener("abort", this._abortHandler);
    this._controller.abort();
    if (this._pendingCancel) this._pendingCancel();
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

  _setSignal(signal) {
    this._externalSignal?.removeEventListener("abort", this._abortHandler);
    this._externalSignal = signal;
    signal?.addEventListener("abort", this._abortHandler, { once: true });
    if (signal?.aborted) this.destroy();
  }

  async _submitOtpCode(code) {
    return this._config._request("POST", `/agentic-tokens/${encodeURIComponent(this._config.tokenId)}/otp`, {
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
  }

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
    if (this._signal?.aborted) throw _cancelled();
    if (this._state === STATE_DESTROYED) throw _verificationError("verification_cancelled", "Session has been destroyed");
    if (typeof this._config.checkoutContext !== "string" || !this._config.checkoutContext ||
        typeof this._config.getCheckoutContext !== "function") {
      throw _verificationError("checkout_context_required", "Current checkout context is required for verification");
    }
    if (this._config.getCheckoutContext() !== this._config.checkoutContext || this._currentContext() !== this._contextSnapshot) {
      throw _verificationError("checkout_context_changed", "Checkout context changed. Start a new session");
    }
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
        const attrs = await this._continuationOptions({
          continuation: "registration_complete", authType: "AUTHENTICATE", reasonCode: "PAYMENT",
        });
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
      if (typeof raw?.fidoBlob !== "string" || !raw.fidoBlob.trim() || typeof identifier !== "string" || !identifier) throw _verificationError("payment_evidence_unavailable", "Visa returned no PAYMENT evidence");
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
      if (this._popup && !this._popup.closed) this._popup.close();
      this._popup = null;
      this._challengeIframe?.remove();
      this._challengeIframe = null;
      this._iframeEl.width = "0";
      this._iframeEl.height = "0";
      this._iframeEl.style.width = "0";
      this._iframeEl.style.height = "0";
    }
  }

  _openWebChallenge(embedded) {
    if (!embedded) {
      this._popup = _openVerificationPopup(window, "popup,width=500,height=650",
        "Allow popups to continue verification", "popup_blocked");
      return this._popup;
    }
    this._challengeIframe = document.createElement("iframe");
    this._challengeIframe.title = "Visa 3DS verification";
    this._challengeIframe.allow = "payment *; publickey-credentials-get *; publickey-credentials-create *";
    this._challengeIframe.style.cssText = "display:block;width:100%;max-width:500px;height:650px;border:0";
    (this._iframeEl.parentElement || document.body).appendChild(this._challengeIframe);
    return this._challengeIframe.contentWindow;
  }

  async _verifyWebChallenge() {
    const embedded = this._config.threeDsPresentation === "iframe";
    const callback = embedded ? null : _callbackAddress(this._config.callbackUrl, this._config._mock);
    const source = _verificationUrl(this.webChallenge.source,
      "Visa returned an unsupported challenge URL", "unsupported_context");
    if (source.protocol !== "https:" || source.username || source.password) {
      throw _verificationError("unsupported_context", "Visa returned an unsupported challenge URL");
    }
    if (this._config._mock) _localOrigin(source.origin);
    const attempt = crypto.randomUUID();
    if (embedded) source.searchParams.set("wpcallback", "postmessage");
    else {
      callback.searchParams.set("attempt_id", attempt);
      callback.searchParams.set("frontend_origin", window.location.origin);
      source.searchParams.set("wpcallback", callback.href);
    }
    const target = this._openWebChallenge(embedded);
    if (!embedded && this._config.beforePopupNavigate) await _withAbort(this._config.beforePopupNavigate(target), this._signal);
    this._assertCurrent();
    const wait = _browserWait({ source: target, origin: embedded ? _issuerChallengeOrigin(source) : callback.origin, type: "vgs:3ds-result",
      timeout: this._config._europeTimeout, assertCurrent: () => this._assertCurrent(), checkClosed: !embedded,
      ...(embedded ? { parseData: _issuerChallengeResult, allowDescendantSource: true } : {}) });
    this._pendingCancel = wait.cancel;
    // The callback attempt is local correlation data. It contains no card or Visa session data.
    let result;
    try {
      if (embedded) this._challengeIframe.src = source.href;
      else this._popup.location.href = source.href;
      result = await wait.promise;
    } finally { this._pendingCancel = null; }
    if (!embedded && result.attempt_id !== attempt) throw _verificationError("callback_attempt_mismatch", "Verification attempt does not match");
    if (result.stepupresponse === "declined") throw _verificationError("verification_declined", "Issuer declined verification");
    if (result.stepupresponse === "failure") throw _verificationError("verification_failed", "Issuer verification failed");
    if (result.stepupresponse !== "approved") throw _verificationError("invalid_callback", "Invalid verification result");
    const attrs = await this._continuationOptions({
      continuation: "web_challenge", authType: "REGISTER", reasonCode: "DEVICE_BINDING", issuerAuthCode: result.stepupauthcode,
    });
    this._setPreparationResult(attrs);
    if (this.preparationState !== "registration_ready") throw _verificationError("unsupported_context", "Visa did not return REGISTER context");
    return { status: "registration_ready" };
  }

  async _continuationOptions({ continuation, authType, reasonCode, issuerAuthCode }) {
    this._assertCurrent();
    const result = await this._config._request("POST",
      `/agentic-tokens/${encodeURIComponent(this._config.tokenId)}/device-attestations`, {
        data: { type: "device_attestations", attributes: {
          browserData: this._browserData, sessionContext: this._sessionContext,
          client_ref_id: this._config.clientRefId, consumer_email: this._config.consumerEmail,
          auth_type: authType, reason_code: reasonCode,
          continuation,
          ...(issuerAuthCode ? { issuer_auth_code: issuerAuthCode } : {}),
          ...(this._config.authenticationAmount != null ? { authentication_amount: this._config.authenticationAmount } : {}),
          ...(this._config.currencyCode != null ? { currency_code: this._config.currencyCode } : {}),
          ...(this._config.merchantName ? { merchant_name: this._config.merchantName } : {}),
          ...(this._config.merchantUrl ? { merchant_url: this._config.merchantUrl } : {}),
          consumer_locale: this._config.consumerLocale,
        } },
      }, { signal: this._signal });
    this._assertCurrent();
    this._raw = result;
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
      this._popup = _openVerificationPopup(window, "popup,width=400,height=480",
        "Allow popups to authenticate payment", "popup_blocked");
      if (this._config.beforePopupNavigate) await _withAbort(this._config.beforePopupNavigate(this._popup), this._signal);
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
      timeout: this._config._europeTimeout, assertCurrent: () => this._assertCurrent(), checkClosed: payment });
    this._pendingCancel = complete.cancel;
    target.postMessage({ requestID, version: "1", contentType: "application/json", type: "AUTHENTICATE",
      authenticationContext: this._authContext }, this._config._iframeOrigin);
    const result = await complete.promise;
    this._raw = result;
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
      this.preparationState = this.needsWebChallenge ? "web_challenge_pending" : "unsupported_challenge";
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
    if (this._signal?.aborted) throw _cancelled();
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
   * @param {string} [options.consumerEmail] Consumer email address. Required for Visa.
   * @param {string} [options.accessToken] Bearer token for API authentication
   * @param {string} [options.clientRefId] Unique trace ID (auto-generated if omitted)
   * @param {string} [options.authenticationAmount] Amount in major currency units for verification.
   * @param {string} [options.currencyCode] Currency code for the current purchase.
   * @param {string} [options.merchantName] Merchant name for verification.
   * @param {string} [options.merchantUrl] HTTPS merchant application URL for verification.
   * @param {string} [options.consumerLocale] Consumer language and country, such as en_US.
   * @param {function(Window): Promise<void>} [options.beforePopupNavigate] Prepare each blank Europe popup before verification starts.
   * @param {string} [options.threeDsPresentation] Device-binding 3DS uses "popup" (default) or "iframe".
   * @param {string} [options.callbackUrl] HTTPS return page for popup verification.
   * @param {string} [options.checkoutContext] Current buyer, card, and checkout key.
   * @param {Function} [options.getCheckoutContext] Read the current checkout key before continuation.
   * @param {string} [options.mockVppOrigin] Exact loopback provider origin for local simulation.
   * @param {string} [options.mockApiBase] Exact loopback API origin for local simulation.
   * @param {string} [options.localApiBase] Same-origin /api/visa-local URL for local API transport.
   * @param {string} [options.apiBase] Override the environment API URL.
   * @param {Function} [options.request] Authenticated transport: (method, path, body, {signal, headers}) => API JSON.
   * @param {number} [options.verificationTimeout] Browser verification timeout in milliseconds.
   * @param {number} [options.timeout] Timeout in ms for iframe setup and browser verification.
   * Iframe setup defaults to 30000 ms. Mastercard verification defaults to 600000 ms.
   * Europe verification uses timeout when supplied and otherwise has no time limit.
   */
  constructor({ tokenId, environment, consumerEmail, accessToken, clientRefId, timeout,
                authenticationAmount, currencyCode, merchantName, merchantUrl, consumerLocale = "en_US",
                mockVppOrigin, mockApiBase, localApiBase, callbackUrl, threeDsPresentation = "popup", checkoutContext, getCheckoutContext, beforePopupNavigate,
                apiBase, request, verificationTimeout } = {}) {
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

    if ((mockVppOrigin !== undefined || mockApiBase !== undefined || localApiBase !== undefined)
      && (apiBase !== undefined || request !== undefined)) {
      throw new VgsAgenticAuthError("Use either an API override or local transport options");
    }
    if (localApiBase !== undefined && (!["local", "live"].includes(environment) || !["localhost", "127.0.0.1", "[::1]"].includes(_verificationUrl(window.location.origin, "localApiBase requires an exact loopback page origin").hostname) || mockVppOrigin !== undefined || mockApiBase !== undefined
        || localApiBase !== `${window.location.origin}/api/visa-local`)) {
      throw new VgsAgenticAuthError("localApiBase requires a loopback page, local or live environment, and the same-origin /api/visa-local URL without mock options");
    }
    if (mockVppOrigin !== undefined || mockApiBase !== undefined) {
      if (environment !== "local" || !mockVppOrigin) {
        throw new VgsAgenticAuthError("Mock origins require the local environment and mockVppOrigin");
      }
      _localOrigin(window.location.origin);
      _localOrigin(mockVppOrigin);
      _localOrigin(mockApiBase === undefined ? env.apiBase : mockApiBase);
    }

    this.beforePopupNavigate = beforePopupNavigate;
    this.threeDsPresentation = threeDsPresentation;
    this.callbackUrl = callbackUrl;
    this.checkoutContext = checkoutContext;
    this.getCheckoutContext = getCheckoutContext;
    this._mock = Boolean(mockVppOrigin);
    this.tokenId = tokenId;
    this.consumerEmail = consumerEmail;
    this.apiBase = apiBase ?? (localApiBase || mockApiBase || env.apiBase);
    this._transport = request;
    this._verificationActive = false;
    this.accessToken = accessToken || null;
    this.clientRefId = clientRefId || crypto.randomUUID();
    this._euBrowserSetup = /^56475345-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(this.clientRefId);
    this.timeout = timeout ?? DEFAULT_TIMEOUT_MS;
    this.verificationTimeout = verificationTimeout ?? DEFAULT_VERIFICATION_TIMEOUT_MS;
    this._europeTimeout = verificationTimeout ?? timeout;
    this._iframeOrigin = mockVppOrigin || env.iframeOrigin;
    this._apiKey = env.apiKey;
    this.authenticationAmount = authenticationAmount || "100";
    this._purchaseAmount = authenticationAmount;
    this.currencyCode = currencyCode || "840";
    this._purchaseCurrency = currencyCode;
    this.merchantName = merchantName || null;
    this.merchantUrl = merchantUrl || null;
    this.consumerLocale = consumerLocale;
  }

  _validateEuropeOptions() {
    if (!["popup", "iframe"].includes(this.threeDsPresentation)) {
      throw new VgsAgenticAuthError("Unknown 3DS presentation");
    }
    if (this.beforePopupNavigate !== undefined && typeof this.beforePopupNavigate !== "function") {
      throw new VgsAgenticAuthError("beforePopupNavigate must be a function");
    }
    if (typeof this._purchaseAmount !== "string" || !this._purchaseAmount.trim()
      || typeof this._purchaseCurrency !== "string" || !this._purchaseCurrency.trim()) {
      throw _verificationError("purchase_context_required", "Europe verification requires the purchase amount and currency");
    }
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
   * Completed verification returns { status: "verified", assuranceData, raw }.
   * Pending Europe results retain their session without payment assurance data.
   * Call directly from a click handler; an optional AbortSignal cancels and cleans up.
   * Europe calls without a session return preparation state.
   * Pass that session from each subsequent user click to run one verification phase.
   * Only completed PAYMENT authentication returns status "verified".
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
  async verify(options = {}) {
    const { container, session, method } = options;
    const signal = options.signal ?? session?._externalSignal;
    if (this._verificationActive) throw new VgsAgenticAuthError("Verification is already running.");
    if (session && session._config !== this) throw new VgsAgenticAuthError("The session belongs to another verification flow.");
    if (signal?.aborted) throw _cancelled();
    this._verificationActive = true;
    let current = session;
    let pending = false;
    const aborted = () => current?.destroy();
    signal?.addEventListener("abort", aborted, { once: true });
    try {
      if (this.clientRefId.startsWith("vgs:ms:") || method?.method === "3DS") {
        return await this._verifyMastercard({ ...options, signal });
      }
      current ??= await this.startSession(container, { signal });
      current._setSignal(signal);
      if (current._signal.aborted) throw _cancelled();
      const result = await this._verifyVisa(current, { ...options, prepare: !session });
      pending = result.status !== "verified";
      return result;
    } finally {
      signal?.removeEventListener("abort", aborted);
      if (!pending) current?.destroy();
      this._verificationActive = false;
    }
  }

  async _verifyMastercard({ method, signal, browser = {}, onExchange }) {
    if (!this.clientRefId.startsWith("vgs:ms:") || method?.method !== "3DS"
      || typeof method.identifier !== "string" || !method.identifier) {
      throw new VgsAgenticAuthError("Choose a 3DS method from lookup and use the enrollment client_ref_id.");
    }
    const origin = window.location.origin;
    const language = globalThis.navigator?.language ?? "";
    const popup = launchThreeDs(window, async () => {
      const body = await this._request("POST",
        `/agentic-tokens/${encodeURIComponent(this.tokenId)}/otp/${encodeURIComponent(method.identifier)}`, {
          data: { type: "otp_methods", attributes: {
            ...browser,
            client_ref_id: this.clientRefId,
            browser_origin: origin,
            dpa_locale: browser.dpa_locale ?? (/^[a-z]{2}[-_][a-z]{2}$/i.test(language)
              ? language.replace("-", "_") : "en_US"),
          } },
        }, { signal });
      return readAuthenticationUiPreparation(body, this.tokenId, method.identifier, origin);
    }, origin, onExchange, {
      signal, timeout: this.verificationTimeout,
    });
    return { status: "verified", ...await popup.result };
  }

  async _verifyVisa(current, { onSession, onChallenge, prepare }) {
    if (!current._europe) this._presentVisaSession(current);
    onSession?.(current);
    if (current._signal.aborted) throw _cancelled();
    if (current._europe && ["unsupported_context", "unsupported_challenge"].includes(current.preparationState)) {
      throw _verificationError(current.preparationState, "Visa did not return supported verification context");
    }
    if (current._europe && prepare) return this._pendingResult(current);
    if (current.needsOtp) {
      if (!onChallenge) throw new VgsAgenticAuthError("Provide onChallenge(session) to collect the issuer OTP.");
      await _withAbort(Promise.resolve(onChallenge(current)), current._signal);
    }
    const assuranceData = await _withAbort(current.authenticate(), current._signal);
    if (current._europe && !Array.isArray(assuranceData)) return this._pendingResult(current);
    return { status: "verified", assuranceData, raw: current._raw };
  }

  _presentVisaSession(session) {
    if (!session.needsPasskey) {
      session.iframe.style.display = "none";
      return;
    }
    session.iframe.title = "Cardholder verification";
    session.iframe.width = "390";
    session.iframe.height = "400";
    Object.assign(session.iframe.style, { display: "block", width: "100%", maxWidth: "390px", height: "400px" });
  }

  _pendingResult(session) {
    return { status: session.preparationState, session, raw: session._raw };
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
    if (signal?.aborted) throw _cancelled();
    const { iframeEl, requestID } = await this._openVisaFrame(container || document.body, signal);
    try {
      const data = await this._createVisaSession(iframeEl, requestID, signal);
      const attestation = await this._attestVisaDevice(data, signal);
      if (attestation.data.attributes.preparation === true && !this._euBrowserSetup) {
        throw new VgsAgenticAuthError("Use the clientRefId returned by EU enrollment");
      }
      if (attestation.data.attributes.preparation === true && (data.requestID !== requestID || data.result !== "COMPLETE"
        || !data.sessionContext?.secureToken || !data.browserData || !data.dfpSessionID)) {
        throw new VgsAgenticAuthError("Incomplete browser session context");
      }
      if (signal?.aborted) throw _cancelled();
      return new Session(this, iframeEl, requestID, data.sessionContext, data.browserData,
        data.dfpSessionID || "", attestation, signal);
    } catch (error) {
      this._discardVisaFrame(iframeEl, requestID);
      throw error;
    }
  }

  async _openVisaFrame(container, signal) {
    let iframeEl;
    const ready = _waitForIframeMessage(this._iframeOrigin, "AUTH_READY", this.timeout,
      { signal, source: () => iframeEl?.contentWindow });
    iframeEl = _createIframe(container, this._iframeOrigin, this._apiKey);
    try {
      const { requestID } = await ready;
      if (this._euBrowserSetup && (typeof requestID !== "string" || !requestID)) {
        throw new VgsAgenticAuthError("Missing browser session requestID");
      }
      return { iframeEl, requestID };
    } catch (error) {
      iframeEl.remove();
      throw error;
    }
  }

  async _createVisaSession(iframeEl, requestID, signal) {
    const created = _waitForIframeMessage(this._iframeOrigin, "AUTH_SESSION_CREATED", this.timeout,
      { signal, source: () => iframeEl.contentWindow,
        requestID: this._euBrowserSetup ? requestID : undefined, allowMissingRequestID: true });
    _sendIframeCommand(iframeEl, this._iframeOrigin, requestID, {
      type: "CREATE_AUTH_SESSION",
      ...(this._euBrowserSetup ? { client: { id: this._apiKey } } : {}),
    });
    const data = await created;
    if (this._euBrowserSetup && data.result && data.result !== "COMPLETE") {
      throw new VgsAgenticAuthError("Incomplete browser session context");
    }
    return data;
  }

  _attestVisaDevice({ browserData, sessionContext }, signal) {
    return this._request("POST", `/agentic-tokens/${encodeURIComponent(this.tokenId)}/device-attestations`, {
      data: { type: "device_attestations", attributes: {
        browserData,
        sessionContext,
        client_ref_id: this.clientRefId,
        consumer_email: this.consumerEmail,
        auth_type: "AUTHENTICATE",
        reason_code: "PAYMENT",
        ...(this.authenticationAmount != null ? { authentication_amount: this.authenticationAmount } : {}),
        ...(this.currencyCode != null ? { currency_code: this.currencyCode } : {}),
        ...(this.merchantName ? { merchant_name: this.merchantName } : {}),
        ...(this.merchantUrl ? { merchant_url: this.merchantUrl, consumer_locale: this.consumerLocale,
          authentication_amount: this._purchaseAmount ?? null, currency_code: this._purchaseCurrency ?? null } : {}),
      } },
    }, { signal });
  }

  _discardVisaFrame(iframeEl, requestID) {
    try {
      _sendIframeCommand(iframeEl, this._iframeOrigin, requestID, { type: "CLOSE_AUTH_SESSION" });
    } catch {
      // The browser can remove the iframe before this cleanup runs.
    }
    iframeEl.remove();
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

export { VgsAgenticAuth, VgsAgenticAuthError, launchThreeDs, readAuthenticationUiPreparation, readThreeDsResult };
