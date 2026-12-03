import { useEffect, useState } from "react";
import { fetchVisaCardImage, type VisaCardDisplay } from "../card-art";
import "./VisaCard.css";

export function VisaCard({ card }: { card: VisaCardDisplay }) {
  const [image, setImage] = useState<{ guid: string; src: string } | null>(null);
  const [failedGuid, setFailedGuid] = useState<string | null>(null);
  const guid = card.artGuid;
  const src = image?.guid === guid && failedGuid !== guid ? image?.src : undefined;
  useEffect(() => {
    if (!guid) return;
    const controller = new AbortController();
    void fetchVisaCardImage(guid, controller.signal).then((src) => {
      if (!controller.signal.aborted) { setImage({ guid, src }); setFailedGuid(null); }
    }).catch(() => { if (!controller.signal.aborted) setFailedGuid(guid); });
    return () => controller.abort();
  }, [guid]);
  const label = `${card.description || "Visa card"}${card.lastFour ? ` ending in ${card.lastFour}` : ""}`;
  return <figure className="visa-card" aria-label="Selected Visa card">
    <div className="visa-card-visual" style={{ backgroundColor: card.backgroundColor || "#1a1f71", color: card.foregroundColor || "#ffffff" }}>
      {src && <img src={src} alt={label} onError={() => setFailedGuid(guid || null)} />}
      <span className="visa-card-number" style={{ color: card.foregroundColor || "#ffffff" }}>
        Visa{card.lastFour ? ` ${card.lastFour}` : ""}
      </span>
    </div>
    <figcaption><span>{card.description || "Visa card"}</span>{card.issuerName && <span>{card.issuerName}</span>}</figcaption>
    {guid && failedGuid === guid && <small>Card artwork unavailable</small>}
  </figure>;
}
