import { useEffect, useState } from "react";
import type { TraceEntry } from "../agent-trace";

function duration(ms: number) {
  return ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

function Json({ label, value }: { label: string; value: unknown }) {
  if (value == null) return null;
  return <div className="activity-json">
    <span>{label}</span>
    <pre>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</pre>
  </div>;
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function CallRow({ entry, now }: { entry: TraceEntry; now: number }) {
  const [open, setOpen] = useState(false);
  return <li className={`activity-call activity-${entry.outcome}`}>
    <span className="activity-dot" aria-hidden="true" />
    <div className="activity-call-body">
      <button type="button" className="activity-call-head" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="activity-call-title">{entry.title}</span>
        <span className="activity-call-meta">
          <span className={`activity-status activity-status-${entry.outcome}`}>
            {entry.outcome === "pending" ? "running" : entry.status ?? "failed"}
          </span>
          <span className="activity-time">{duration((entry.endedAt ?? now) - entry.startedAt)}</span>
          <span className="activity-chevron" aria-hidden="true" />
        </span>
      </button>
      <code className="activity-endpoint"><b className={`activity-method activity-method-${entry.method.toLowerCase()}`}>{entry.method}</b>{entry.path}</code>
      {open && <div className="activity-io">
        {entry.error && <p className="activity-error">{entry.error}</p>}
        <Json label="Request" value={entry.request} />
        <Json label={`Response${entry.status ? ` · HTTP ${entry.status}` : ""}`} value={entry.response} />
      </div>}
    </div>
  </li>;
}

/** The Agentic API calls behind one assistant message, folded under the message text. */
export function UnderTheHood({ entries, current }: { entries: TraceEntry[]; current: boolean }) {
  const running = entries.some((entry) => entry.outcome === "pending");
  const failed = entries.some((entry) => entry.outcome === "error");
  const now = useNow(running);
  const [toggled, setToggled] = useState<boolean | null>(null);
  if (!entries.length) return null;
  const open = toggled ?? current;
  const state = running ? "running" : failed ? "error" : "done";
  return <div className={`activity activity-group-${state}`}>
    <button type="button" className="activity-group-head" aria-expanded={open} onClick={() => setToggled(!open)}>
      <span className="activity-group-icon" aria-hidden="true" />
      <span className="activity-group-meta">{entries.length} agentic-api {entries.length === 1 ? "call" : "calls"}</span>
      <span className="activity-chevron" aria-hidden="true" />
    </button>
    {open && <ol className="activity-steps">{entries.map((entry) => <CallRow key={entry.id} entry={entry} now={now} />)}</ol>}
  </div>;
}
