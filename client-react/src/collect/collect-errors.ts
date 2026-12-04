const FIELD_LABELS: Record<string, string> = {
  pan: "Card number", card_number: "Card number", cvc: "CVV", cvv: "CVV",
  expiration_date: "Expiration", exp: "Expiration",
};

export function collectValidationMessage(error: unknown): string | null {
  if (!error || typeof error !== "object" || error instanceof Error || Array.isArray(error)) return null;
  const messages: string[] = [];
  for (const [field, value] of Object.entries(error)) {
    if (!value || typeof value !== "object" || !("errorMessages" in value) || !Array.isArray(value.errorMessages)) continue;
    for (const message of value.errorMessages) {
      if (typeof message !== "string" || !message.trim()) continue;
      messages.push(`${FIELD_LABELS[field] ?? "Card field"}: ${message.trim()}`);
    }
  }
  return messages.length ? [...new Set(messages)].join(" ") : null;
}

export function collectFailureMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "Card creation could not be confirmed. Return to the agent and check the result before saving again.";
}
