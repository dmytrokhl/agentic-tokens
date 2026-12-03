import { readMockConfig } from "./mock-config.js";
import { AsyncLocalStorage } from "node:async_hooks";

const profiles = new AsyncLocalStorage();

export function euProfileConfigured(env = process.env) {
  return Boolean(env.VGS_EU_CLIENT_ID && env.VGS_EU_CLIENT_SECRET && env.VGS_EU_VAULT_ID);
}

export function withDemoProfile(profile, callback) {
  if (profile && profile !== "default" && profile !== "eu") throw new Error("Unknown demo profile.");
  if (profile === "eu" && readMockConfig()) return profiles.run("default", callback);
  const euCredentialKeys = ["VGS_EU_CLIENT_ID", "VGS_EU_CLIENT_SECRET", "VGS_EU_VAULT_ID"];
  if (profile === "eu" && euCredentialKeys.some((key) => process.env[key]) && !euProfileConfigured()) {
    throw new Error("Set all three EU credential fields, or omit them to use the existing demo vault.");
  }
  return profiles.run(profile === "eu" ? "eu" : "default", callback);
}

export function demoEnvironment() {
  if (profiles.getStore() !== "eu") return process.env;
  const env = { ...process.env };
  for (const key of ["CLIENT_ID", "CLIENT_SECRET", "VAULT_ID", "VAULT_ENV", "API_URL", "CMP_API_URL", "AUTH_URL"]) {
    if (process.env[`VGS_EU_${key}`]) env[`VGS_${key}`] = process.env[`VGS_EU_${key}`];
  }
  env.VGS_VAULT_ENV = process.env.VGS_EU_VAULT_ENV || process.env.VGS_VAULT_ENV || "sandbox";
  return env;
}
