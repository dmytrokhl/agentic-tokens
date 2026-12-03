export interface CertificationServer {
  mode: "sandbox" | "live";
  label: string;
  origin: string;
  url: string;
}

export function certificationServerTarget(servers: CertificationServer[], mode: string, currentOrigin: string): string {
  const current = servers.find((server) => server.origin === currentOrigin);
  const selected = servers.find((server) => server.mode === mode);
  if (!current || !selected || !["sandbox", "live"].includes(mode)) throw new Error("The selected server is not configured.");
  const url = new URL(selected.url);
  if (url.protocol !== "https:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || url.origin !== selected.origin || url.username || url.password
    || url.pathname !== "/" || url.search !== "?flow=visa-eu-dummy-agent" || url.hash) {
    throw new Error("The selected server requires a configured local HTTPS address.");
  }
  return url.href;
}
