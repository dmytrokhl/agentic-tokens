export function isLocalVisaApi(apiUrl) {
  try {
    const api = new URL(apiUrl);
    return ["http:", "https:"].includes(api.protocol)
      && ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(api.hostname)
      && !api.username && !api.password && api.pathname === "/" && !api.search && !api.hash;
  } catch { return false; }
}

export function europeBrowserConfig(env = process.env) {
  const api = new URL(env.VGS_API_URL || "https://gw-01-sandbox.vgsapi.com");
  const local = isLocalVisaApi(api.href);
  const visaEnvironment = local ? (env.VGS_VAULT_ENV === "live" ? "live" : "local")
    : api.origin === "https://gw-01-sandbox.vgsapi.io" ? "dev"
      : api.origin === "https://gw-01-sandbox.vgsapi.com" ? "sandbox"
        : api.origin === "https://gw-01-live.vgsapi.com" ? "live" : null;
  const value = env.AGENTIC_VISA_EU_CALLBACK_URL;
  const transport = local && env.VGS_VAULT_ENV === "live" ? { visaLocalApi: true,
    ...(env.AGENTIC_DEVELOPER_LIVE_TESTING === "1" ? { developerLiveTesting: true } : {}) } : {};
  if (!value) return { visaEuCallbackUrl: null, visaEnvironment, ...transport };
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("AGENTIC_VISA_EU_CALLBACK_URL must be an HTTPS callback URL without query parameters.");
  }
  return { visaEuCallbackUrl: url.href, visaEnvironment, ...transport };
}
