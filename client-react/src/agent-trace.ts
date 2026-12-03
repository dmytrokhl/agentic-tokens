// Records the agent's calls to the VGS Agentic API (Maranui) so the conversation can show each
// request and response, the way the Europe sample does. Demo-server plumbing (config, Collect
// sessions, access tokens, the checkout runner) is left out. Every value passes through
// `redactTrace` before it is stored: access tokens and card data never reach the screen.

export type TraceOutcome = "pending" | "ok" | "error";

export interface TraceEntry {
  id: number;
  stage: number;
  title: string;
  method: string;
  /** The Agentic API path, even when the browser reached it through the demo server. */
  path: string;
  startedAt: number;
  endedAt?: number;
  outcome: TraceOutcome;
  status?: number;
  request?: unknown;
  response?: unknown;
  error?: string;
}

export interface CallStart { method: string; url: URL; request: unknown }
export interface CallEnd { status?: number; ok: boolean; response: unknown; error?: string }

const SECRET_KEYS = new Set(["access_token", "refresh_token", "id_token", "client_secret", "authorization", "password",
  "pan", "card_number", "cvv", "cvc", "cvv2", "cid", "account_number",
  "otp", "otpvalue", "issuer_auth_code", "stepupauthcode", "securetoken", "secure_token",
  "authenticationcontext", "authentication_context", "authenticationrequest", "requestpayload",
  "assurance_data", "assurancedata", "fidoblob", "fidoassertiondata", "stepuprequest"]);
const LAST4_KEYS = new Set(["network_token", "token_number"]);
const LONG_STRING = 96;

export function redactTrace(value: unknown, key = ""): unknown {
  const name = key.toLowerCase();
  if (value == null) return value;
  if (SECRET_KEYS.has(name)) return "[redacted]";
  if (typeof value === "string") {
    if (LAST4_KEYS.has(name)) return `•••• ${value.slice(-4)}`;
    if (name === "cryptogram") return "[redacted]";
    return value.length > LONG_STRING ? `${value.slice(0, 24)}… (${value.length} chars)` : value;
  }
  if (Array.isArray(value)) return value.map((item) => redactTrace(item));
  if (typeof value === "object") {
    // A cryptogram object carries its secret under `value`; other `value` fields are ordinary.
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([field, item]) =>
      [field, name === "cryptogram" && field === "value" ? "[redacted]" : redactTrace(item, field)]));
  }
  return value;
}

export function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string" || !raw) return raw ?? null;
  try { return JSON.parse(raw); } catch { return raw; }
}

const VGS_HOST = /(^|\.)vgsapi\.(com|io)$/;
const enc = encodeURIComponent;

// Mirrors the demo server's proxies (server/server.js, v2-adapter.js, device-bindings.js).
function proxiedPath(method: string, route: string, query: URLSearchParams): string | null {
  const q = (key: string) => enc(query.get(key) ?? "");
  const enroll = route.match(/^\/api\/cards\/([^/]+)\/agentic-tokens$/);
  if (enroll && method === "POST") return `/cards/${enroll[1]}/agentic-tokens`;
  if (route === "/api/device-bindings" && method === "DELETE") return `/agentic-tokens/${q("tokenId")}/device-bindings/${q("deviceId")}`;
  const operation = route.match(/^\/api\/(cryptograms|confirmations|intents)$/)?.[1];
  if (!operation) return null;
  if (query.get("visaFlow") === "v2") {
    const base = `/agentic-tokens/v2/cards/${q("cardId")}/${q("tokenId")}`;
    if (operation === "cryptograms") return query.get("intentId") ? `${base}/intents/${q("intentId")}/cryptograms` : `${base}/cryptograms`;
    if (operation === "confirmations") return `${base}/intents/${q("intentId")}/confirmations`;
    return method === "DELETE" ? `${base}/intents/${q("intentId")}` : null;
  }
  if (operation === "cryptograms") {
    return query.get("cardId") ? `/cards/${q("cardId")}/agentic-tokens/${q("tokenId")}/cryptograms`
      : `/agentic-tokens/${q("tokenId")}/intents/${q("intentId")}/cryptograms`;
  }
  if (operation === "confirmations") return `/agentic-tokens/${q("tokenId")}/intents/${q("intentId")}/confirmations`;
  return method === "POST" ? `/agentic-tokens/${q("tokenId")}/intents` : `/agentic-tokens/${q("tokenId")}/intents/${q("intentId")}`;
}

/** The Agentic API path a browser call reaches, or null when it never reaches the Agentic API. */
export function maranuiPath(method: string, url: URL, origin: string): string | null {
  if (url.origin === origin) {
    const local = url.pathname.match(/^\/api\/visa-(?:eu-)?local(\/agentic-tokens\/.*)$/);
    return local ? local[1] : proxiedPath(method, url.pathname, url.searchParams);
  }
  const direct = VGS_HOST.test(url.hostname) || (["localhost", "127.0.0.1"].includes(url.hostname) && url.port === "8081");
  return direct ? `${url.pathname}${url.search}` : null;
}

const ATTESTATION_TITLES: Record<string, string> = {
  "AUTHENTICATE/PAYMENT": "Ask Visa for PAYMENT authentication",
  "REGISTER/DEVICE_BINDING": "Ask Visa for passkey registration",
};

export function describeCall(method: string, path: string, request: unknown): string {
  const route = path.split("?")[0];
  const attributes = (request as { data?: { attributes?: Record<string, unknown> } } | null)?.data?.attributes ?? {};
  if (/\/device-attestations$/.test(route)) {
    return attributes.continuation ? `Continue Visa verification (${String(attributes.continuation).replace(/_/g, " ")})`
      : ATTESTATION_TITLES[`${attributes.auth_type}/${attributes.reason_code}`] ?? "Send device attestation to Visa";
  }
  const rules: [string, RegExp, string][] = [
    ["POST", /^\/cards\/[^/]+\/agentic-tokens$/, "Enroll the card with Visa"],
    ["POST", /\/otp\/.+$/, "Submit the one-time passcode"],
    ["POST", /\/otp$/, "Request a one-time passcode"],
    ["DELETE", /\/device-bindings\/[^/]+$/, "Remove the device binding"],
    ["POST", /\/cryptograms$/, "Request the payment credential"],
    ["POST", /\/confirmations$/, "Report the transaction outcome to Visa"],
    ["POST", /\/intents$/, "Create the payment instruction"],
    ["DELETE", /\/intents\/[^/]+$/, "Cancel the payment instruction"],
  ];
  return rules.find(([verb, pattern]) => verb === method && pattern.test(route))?.[2] ?? `${method} ${route}`;
}

export function finishEntry(entries: TraceEntry[], id: number, end: CallEnd, now: number): TraceEntry[] {
  return entries.map((entry) => entry.id !== id ? entry : {
    ...entry, endedAt: now, status: end.status, response: redactTrace(end.response),
    outcome: end.ok ? "ok" : "error", ...(end.error ? { error: end.error } : {}),
  });
}

/** Wraps window.fetch for as long as the agent is on screen. Returns the restore function. */
export function interceptFetch(onCall: (start: CallStart) => ((end: CallEnd) => void) | null): () => void {
  const original = window.fetch;
  const wrapped: typeof fetch = async (input, init) => {
    let finish: ((end: CallEnd) => void) | null = null;
    try {
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      finish = onCall({ method, url, request: parseJson(init?.body) });
    } catch { finish = null; }
    try {
      const response = await original.call(window, input, init);
      if (finish) {
        const done = finish;
        response.clone().text().then((raw) => done({ status: response.status, ok: response.ok, response: parseJson(raw) }),
          () => done({ status: response.status, ok: response.ok, response: null }));
      }
      return response;
    } catch (error) {
      finish?.({ ok: false, response: null, error: error instanceof Error ? error.message : "Network error" });
      throw error;
    }
  };
  window.fetch = wrapped;
  return () => { if (window.fetch === wrapped) window.fetch = original; };
}
