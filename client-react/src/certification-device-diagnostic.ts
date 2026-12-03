import { requireEuropeDeviceContext, type EuropeDeviceContext } from "./europe-payment.ts";

interface BrowserModelSource {
  userAgentData?: { getHighEntropyValues: (hints: string[]) => Promise<{ model?: string }> };
}

export async function readBrowserDeviceModel(source: BrowserModelSource = navigator as BrowserModelSource): Promise<string> {
  try {
    const hints = await source.userAgentData?.getHighEntropyValues(["model"]);
    return typeof hints?.model === "string" ? hints.model.trim() : "";
  } catch { return ""; }
}

export function confirmedDeviceDetails(model: string, manufacturer: string, confirmed: boolean) {
  if (!confirmed || !model.trim() || !manufacturer.trim() || model.trim().length > 255 || manufacturer.trim().length > 255) {
    throw new Error("Confirm your actual device model and manufacturer before starting Case B.");
  }
  return { device_model: model.trim(), device_manufacturer: manufacturer.trim() };
}

export function caseBDeviceContext(context: EuropeDeviceContext, model: string, manufacturer: string, confirmed: boolean): EuropeDeviceContext {
  return { ...requireEuropeDeviceContext(context), country_code: "UA", ...confirmedDeviceDetails(model, manufacturer, confirmed) };
}

export function credentialDeviceAttributes(context: EuropeDeviceContext | null, {
  fridayAppInstance = false, realDeviceCountry, mode, productionDeclineTest, checkout,
}: { fridayAppInstance?: boolean; realDeviceCountry?: "UA"; mode: "sandbox" | "live"; productionDeclineTest: boolean; checkout: boolean }) {
  const actual = requireEuropeDeviceContext(context);
  if (!fridayAppInstance) {
    if (realDeviceCountry && (!actual.device_model?.trim() || !actual.device_manufacturer?.trim())) {
      throw new Error("Case B requires the actual device model and manufacturer.");
    }
    return { device_context: realDeviceCountry ? { ...actual, country_code: realDeviceCountry } : actual };
  }
  if (mode !== "live" || !productionDeclineTest || checkout) {
    throw new Error("Friday appInstance diagnostics require the production test without merchant checkout.");
  }
  if (realDeviceCountry) throw new Error("Friday exact and real-device country cannot be selected together.");
  return {};
}
