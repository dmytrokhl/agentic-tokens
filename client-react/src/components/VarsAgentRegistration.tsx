import { useId, useState } from "react";
import { varsRegistrationRequest, type VarsAgentDetails } from "../vars-registration";
import { Button } from "./ui";

const fields: { key: keyof VarsAgentDetails; label: string; type: string }[] = [
  { key: "name", label: "Agent name", type: "text" },
  { key: "domain", label: "Agent domain URL", type: "url" },
  { key: "description", label: "Agent description", type: "text" },
  { key: "contactEmail", label: "Operator contact email", type: "email" },
  { key: "tokenRequestorId", label: "Assigned agent TRID", type: "text" },
];

export function VarsAgentRegistration({ mode, agent, locked, open, onClose }: {
  mode: "sandbox" | "live"; agent: string; locked: boolean; open: boolean; onClose: () => void;
}) {
  const id = useId();
  const [details, setDetails] = useState<VarsAgentDetails>({ name: "", domain: "", description: "", contactEmail: "", tokenRequestorId: "" });
  const [preview, setPreview] = useState<VarsAgentDetails | null>(null);
  const [error, setError] = useState("");

  function prepare() {
    try { setPreview(varsRegistrationRequest(details)); setError(""); }
    catch (error) { setPreview(null); setError(error instanceof Error ? error.message : "Check the agent details."); }
  }

  return <section id="vars-agent-setup" className="certification-vars" aria-label="Step 12 agent registration" hidden={!open}>
    <div className="certification-vars-panel">
      <button className="certification-vars-close" type="button" onClick={onClose}>Close agent setup</button>
      <h2>Step 12 · VARS agent registration</h2>
      <p>Selected server: <strong>{mode === "live" ? "Production" : "Sandbox"}</strong>. Current purchase identity: <strong>{agent}</strong>.</p>
      <p>Register an agent you operate with its assigned TRID. This setup is separate from consumer passkey registration.</p>
      <p role="status" id={`${id}-blocked`}>Registration blocked: the VARS endpoint and authentication for this environment are not verified.
        Existing VIC credentials do not establish VARS access. No Visa request has been sent.</p>
      <fieldset disabled={locked}>
        <legend>Agent details</legend>
        {fields.map(({ key, label, type }) => <div key={key}>
          <label htmlFor={`${id}-${key}`}>{label}</label>
          <input className="input" id={`${id}-${key}`} type={type} value={details[key]} autoComplete="off"
            onChange={(event) => { setDetails({ ...details, [key]: event.target.value }); setPreview(null); setError(""); }} />
        </div>)}
      </fieldset>
      <Button variant="secondary" disabled={locked} onClick={prepare}>Preview registration request</Button>
      <button className="input" type="button" disabled aria-describedby={`${id}-blocked`}>Submit registration to Visa — unavailable</button>
      {error && <p role="alert">{error}</p>}
      {preview && <div><p>Prepared request only: <code>POST /vars/v1/agents</code>. This preview is not registration evidence.</p>
        <pre aria-label="VARS registration request preview">{JSON.stringify(preview, null, 2)}</pre></div>}
      <p>A registration response must return HTTP 201 to establish creation. Keys supplied at registration start deactivated.
        This form does not change the selected purchase identity or the Maranui agent configuration.</p>
    </div>
  </section>;
}
