import { demoProfileHeaders } from "./api.ts";
export interface VisaCardDisplay {
  artGuid?: string;
  backgroundColor?: string;
  foregroundColor?: string;
  labelColor?: string;
  description?: string;
  issuerName?: string;
  lastFour?: string;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function color(value: unknown): string | undefined {
  return typeof value === "string" && /^(?:0x|#)[a-f\d]{6}$/i.test(value) ? value.replace(/^0x/i, "#") : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 255) : undefined;
}

export function readVisaCardDisplay(enrollment: unknown, provision: unknown): VisaCardDisplay | undefined {
  const enrolled = object(enrollment);
  const metadata = object(enrolled.cardMetaData ?? object(provision).cardMetaData);
  const entries = Array.isArray(metadata.cardData) ? metadata.cardData : [];
  const art = entries.map(object).find((item) => item.contentType === "digitalCardArt"
    && typeof item.guid === "string" && /^[A-Za-z0-9]{1,32}$/.test(item.guid));
  const lastFour = object(enrolled.paymentInstrument).last4;
  const result: VisaCardDisplay = {
    artGuid: art?.guid as string | undefined,
    backgroundColor: color(metadata.backgroundColor),
    foregroundColor: color(metadata.foregroundColor),
    labelColor: color(metadata.labelColor),
    description: text(metadata.longDescription) ?? text(metadata.shortDescription),
    issuerName: text(metadata.contactName),
    lastFour: typeof lastFour === "string" && /^\d{4}$/.test(lastFour) ? lastFour : undefined,
  };
  const present = Object.fromEntries(Object.entries(result).filter(([, value]) => value !== undefined));
  return Object.keys(present).length ? present : undefined;
}

export function validVisaCardDisplay(value: unknown): value is VisaCardDisplay {
  const display = object(value);
  const keys = ["artGuid", "backgroundColor", "foregroundColor", "labelColor", "description", "issuerName", "lastFour"];
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(display).every((key) => keys.includes(key))
    && Object.entries(display).every(([key, item]) => {
      if (typeof item !== "string") return false;
      if (key === "artGuid") return /^[A-Za-z0-9]{1,32}$/.test(item);
      if (key.endsWith("Color")) return /^#[a-f\d]{6}$/i.test(item);
      if (key === "lastFour") return /^\d{4}$/.test(item);
      return !!item.trim() && item.length <= 255;
    });
}

export async function fetchVisaCardImage(guid: string, signal: AbortSignal): Promise<string> {
  if (!/^[A-Za-z0-9]{1,32}$/.test(guid)) throw new Error("Invalid card artwork identifier.");
  const response = await fetch(`/api/card-art?${new URLSearchParams({ guid })}`, { signal, headers: demoProfileHeaders() });
  if (!response.ok) throw new Error("Card artwork is unavailable.");
  const body = await response.json();
  const image = object(object(object(body).data).attributes);
  if (image.mime_type !== "image/png" || typeof image.encoded_data !== "string"
    || image.encoded_data.length > 6 * 1024 * 1024 || !/^iVBORw0KGgo[A-Za-z\d+/]*={0,2}$/.test(image.encoded_data)) {
    throw new Error("Invalid card artwork image.");
  }
  return `data:image/png;base64,${image.encoded_data}`;
}
