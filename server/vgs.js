import { demoEnvironment } from "./demo-profile.js";
import { config as loadEnv } from "dotenv";
import { readMockConfig } from "./mock-config.js";
import { getMockProfile, selectMockProfile } from "./local-mock.js";

export const mockConfig = readMockConfig();
if (!mockConfig) loadEnv();

// Shared VGS API client.
// Used by the Express server (Docker) and by Netlify Functions.

export const config = {
  get apiUrl() { return mockConfig?.apiUrl || demoEnvironment().VGS_API_URL || "https://gw-01-sandbox.vgsapi.com"; },
  get cmpApiUrl() { return mockConfig?.simulatorUrl || demoEnvironment().VGS_CMP_API_URL || "https://sandbox.vgsapi.com"; },
  get vaultId() { return mockConfig ? getMockProfile(mockConfig).vaultId : demoEnvironment().VGS_VAULT_ID || ""; },
  get vaultEnv() { return demoEnvironment().VGS_VAULT_ENV || "sandbox"; },
};

const tokens = new Map();

export function setMockProfile(scenario) {
  if (!mockConfig) throw new Error("Local fixture profiles require mock mode.");
  selectMockProfile(mockConfig, scenario);
  tokens.clear();
}

export async function getAccessToken() {
  const profile = mockConfig ? getMockProfile(mockConfig).scenario : null;
  const env = demoEnvironment();
  const authUrl = mockConfig?.authUrl || env.VGS_AUTH_URL || "https://auth.verygoodsecurity.com/auth/realms/vgs/protocol/openid-connect/token";
  const cacheKey = JSON.stringify([authUrl, env.VGS_CLIENT_ID, env.VGS_CLIENT_SECRET, config.vaultId, profile]);
  const cached = tokens.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) return cached.token;

  console.log(`→ AUTH ${authUrl}`);
  const res = await fetch(authUrl, {
    ...(mockConfig && { redirect: "error" }),
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.VGS_CLIENT_ID || "",
      client_secret: env.VGS_CLIENT_SECRET || "",
      grant_type: "client_credentials",
      ...(mockConfig && { profile }),
    }),
  });

  if (!res.ok) {
    throw new Error(`Auth failed (${res.status}).`);
  }

  const data = await res.json();
  if (mockConfig && getMockProfile(mockConfig).scenario !== profile) {
    throw new Error("The local fixture changed during authentication. Retry with the selected fixture.");
  }
  tokens.set(cacheKey, { token: data.access_token, expiresAt: Date.now() + (data.expires_in - 60) * 1000 });
  console.log("← Access token obtained, expires in", data.expires_in, "s");
  return data.access_token;
}

export async function callVgs(baseUrl, method, path, body, { sensitive = false } = {}) {
  if (mockConfig) {
    if (![mockConfig.apiUrl, mockConfig.simulatorUrl].includes(baseUrl)
        || !path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
      throw new Error("Mock requests must use the local API or simulator.");
    }
  }
  const profile = mockConfig ? getMockProfile(mockConfig).scenario : null;
  // Local fixture controls must work after a provider reset, before a new tenant token is available.
  const fixtureControl = mockConfig && baseUrl === mockConfig.simulatorUrl && path === "/mock/scenario";
  const token = fixtureControl ? null : await getAccessToken();
  if (mockConfig && getMockProfile(mockConfig).scenario !== profile) {
    throw new Error("The local fixture changed before the request. Retry with the selected fixture.");
  }
  const url = `${baseUrl}${path}`;
  const logUrl = sensitive ? `${baseUrl}/[sensitive operation]` : `${baseUrl}${path.split("?")[0].replace(/(\/otp)\/.+$/, "$1/[REDACTED]")}`;
  console.log(`→ ${method} ${logUrl}`);
  let res;
  try {
    res = await fetch(url, {
      ...(mockConfig && { redirect: "error" }),
      method,
      headers: {
        "Content-Type": "application/vnd.api+json",
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  } catch (err) {
    throw new Error(`${method} ${logUrl} network failed: ${err.message}`, { cause: err });
  }

  let text = "";
  try {
    text = await res.text();
  } catch (err) {
    throw new Error(`${method} ${logUrl} response read failed: ${err.message}`, { cause: err });
  }

  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  console.log(`← ${res.status} ${method} ${logUrl}`);
  return { status: res.status, data };
}

export function hasCredentials() {
  return Boolean(mockConfig || (demoEnvironment().VGS_CLIENT_ID && demoEnvironment().VGS_CLIENT_SECRET));
}
