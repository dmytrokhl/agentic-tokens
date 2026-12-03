export interface VarsAgentDetails {
  name: string;
  domain: string;
  description: string;
  contactEmail: string;
  tokenRequestorId: string;
}

export function varsRegistrationRequest(details: VarsAgentDetails): VarsAgentDetails {
  const body = { name: details.name.trim(), domain: details.domain.trim(), description: details.description.trim(),
    contactEmail: details.contactEmail.trim(), tokenRequestorId: details.tokenRequestorId.trim() };
  if (!body.name || !body.description) throw new Error("Enter the agent name and description.");
  let domain: URL;
  try { domain = new URL(body.domain); } catch { throw new Error("Enter the agent's HTTP or HTTPS domain URL."); }
  if (!["http:", "https:"].includes(domain.protocol) || domain.username || domain.password) {
    throw new Error("Enter an HTTP or HTTPS domain URL without credentials.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.contactEmail)) throw new Error("Enter the operator's contact email.");
  if (!/^\d{11}$/.test(body.tokenRequestorId)) throw new Error("Enter the agent's assigned 11-digit TRID.");
  return { name: body.name, domain: body.domain, description: body.description,
    contactEmail: body.contactEmail, tokenRequestorId: body.tokenRequestorId };
}
