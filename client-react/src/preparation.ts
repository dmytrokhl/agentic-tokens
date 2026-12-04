export interface VisaProvision {
  tokenInfo?: { tokenStatus?: string };
  status?: string;
}

export function visaProvisioningStatus(provision?: VisaProvision): string | null {
  const status = provision?.tokenInfo?.tokenStatus ?? provision?.status;
  return typeof status === "string" && status.trim() ? status : null;
}

export interface PreparationSession {
  readonly browserContext?: { ipAddress?: string; userAgent?: string };
  preparationState?: string;
  authenticate?: () => Promise<unknown>;
  destroy: () => void;
}

interface PreparationFlow {
  startSession: (container: HTMLElement) => Promise<PreparationSession>;
}

interface PreparationOptions {
  tokenId: string;
  environment: string;
  consumerEmail: string;
  accessToken: string;
  clientRefId: string;
  timeout?: number;
  threeDsPresentation?: "popup" | "iframe";
  callbackUrl: string;
  checkoutContext: string;
  getCheckoutContext: () => string;
  authenticationAmount?: string;
  currencyCode?: string;
  merchantName?: string;
  merchantUrl?: string;
  consumerLocale?: string;
}

export type FlowFactory = (options: PreparationOptions) => PreparationFlow;
