import { demoEnvironment } from "./demo-profile.js";
import { config as loadEnv } from "dotenv";
loadEnv();

// Shared VGS API client.
// Used by the Express server (Docker) and by Netlify Functions.

export const config = {
  get apiUrl() { return demoEnvironment().VGS_API_URL || "https://gw-01-sandbox.vgsapi.com"; },
  get cmpApiUrl() { return demoEnvironment().VGS_CMP_API_URL || "https://sandbox.vgsapi.com"; },
  get vaultId() { return demoEnvironment().VGS_VAULT_ID || ""; },
  get vaultEnv() { return demoEnvironment().VGS_VAULT_ENV || "sandbox"; },
};

const tokens = new Map();

export async function getAccessToken() {
  const env = demoEnvironment();
  const authUrl = env.VGS_AUTH_URL || "https://auth.verygoodsecurity.com/auth/realms/vgs/protocol/openid-connect/token";
  const cacheKey = JSON.stringify([authUrl, env.VGS_CLIENT_ID, env.VGS_CLIENT_SECRET, config.vaultId]);
  const cached = tokens.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) return cached.token;

  console.log(`→ AUTH ${authUrl}`);
  const res = await fetch(authUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.VGS_CLIENT_ID || "",
      client_secret: env.VGS_CLIENT_SECRET || "",
      grant_type: "client_credentials",
    }),
  });

  if (!res.ok) {
    throw new Error(`Auth failed (${res.status}).`);
  }

  const data = await res.json();
  tokens.set(cacheKey, { token: data.access_token, expiresAt: Date.now() + (data.expires_in - 60) * 1000 });
  console.log("← Access token obtained, expires in", data.expires_in, "s");
  return data.access_token;
}

export async function callVgs(baseUrl, method, path, body, { sensitive = false } = {}) {
  const token = await getAccessToken();
  const url = `${baseUrl}${path}`;
  const logUrl = sensitive ? `${baseUrl}/[sensitive operation]` : `${baseUrl}${path.split("?")[0].replace(/(\/otp)\/.+$/, "$1/[REDACTED]")}`;
  console.log(`→ ${method} ${logUrl}`);
  let res;
  try {
    res = await fetch(url, {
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
  return Boolean(demoEnvironment().VGS_CLIENT_ID && demoEnvironment().VGS_CLIENT_SECRET);
}
