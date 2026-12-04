export function europeVerificationAction(phase: string): "existing" | "binding" | "complete" | null {
  if (phase === "authentication_ready") return "existing";
  if (phase === "web_challenge_pending" || phase === "registration_ready") return "binding";
  if (phase === "prepared") return "complete";
  return null;
}

export function europePreparationError(error: unknown): string {
  const { code, status } = (error ?? {}) as { code?: string; status?: number };
  if (code === "verification_timeout") return "Visa verification timed out. Check your connection and try checking the passkey again.";
  if (code === "popup_blocked") return "Allow popups for this site, then check the passkey again.";
  if (code === "checkout_context_changed") return "Verification details changed. Check the passkey again with the current details.";
  if (typeof status === "number" && status >= 400 && status <= 599) {
    return `The verification API returned HTTP ${status}. Check the sandbox configuration, then try again.`;
  }
  return "Could not check the passkey. Check the Visa browser session and sandbox connection, then try again.";
}
