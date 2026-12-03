function localHttpsOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || url.origin !== value || url.username || url.password) {
    throw new Error("Certification servers require exact local HTTPS origins.");
  }
  return url.origin;
}

export function certificationServers({ mode, appOrigin, env }) {
  const configured = {
    sandbox: env.AGENTIC_CERTIFICATION_SANDBOX_APP_ORIGIN,
    live: env.AGENTIC_CERTIFICATION_LIVE_APP_ORIGIN,
  };
  for (const origin of Object.values(configured)) if (origin) localHttpsOrigin(origin);
  if (configured[mode] && configured[mode] !== appOrigin) throw new Error("The current certification server origin does not match its environment.");
  configured[mode] = appOrigin;
  if (configured.sandbox === configured.live) throw new Error("Sandbox and production require different origins.");
  return Object.entries(configured).filter(([, origin]) => origin).map(([mode, origin]) => ({
    mode, label: mode === "sandbox" ? "Sandbox" : "Production", origin,
    url: `${origin}/?flow=visa-eu-dummy-agent`,
  }));
}
