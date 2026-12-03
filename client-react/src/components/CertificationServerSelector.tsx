import { useState } from "react";
import { apiResponse } from "../api";
import { certificationServerTarget, type CertificationServer } from "../certification-servers";
import { Field } from "./ui";

export function CertificationServerSelector({ servers, mode, locked }: {
  servers: CertificationServer[]; mode: "sandbox" | "live"; locked: boolean;
}) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const peers = servers.filter((server) => server.mode !== mode).flatMap((server) => {
    try { return [{ ...server, url: certificationServerTarget(servers, server.mode, location.origin) }]; }
    catch { return []; }
  });

  async function select(value: string) {
    if (locked || checking || value === mode) return;
    setChecking(true); setError("");
    try {
      const response = await apiResponse<{ enabled: boolean; browser?: { state: string } }>("GET", "/certification/recording");
      if (!response.ok) throw new Error("Check recording status before changing servers.");
      if (response.body.enabled || response.body.browser?.state === "starting") throw new Error("Stop recording before changing servers, or open the other server in a new tab.");
      window.location.assign(certificationServerTarget(servers, value, location.origin));
    } catch (error) { setError(error instanceof Error ? error.message : "The server could not be changed."); setChecking(false); }
  }

  if (!peers.length) return null;
  return <div className="certification-verification-settings">
    <Field label="Server"><select className="input" aria-label="Certification server" aria-describedby="certification-server-help"
      value={mode} disabled={locked || checking} onChange={(event) => void select(event.target.value)}>
      {servers.map((server) => <option key={server.mode} value={server.mode}>{server.label}</option>)}
    </select></Field>
    <p id="certification-server-help">{locked ? "This journey stays on its server. Open the other server in a new tab to test alongside it."
      : "Changing servers opens a fresh journey. Credentials and recordings stay separate."}</p>
    {peers.map((server) => <p key={server.mode}><a href={server.url} target="_blank" rel="noopener noreferrer">Open {server.label} in a new tab ↗</a></p>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}
