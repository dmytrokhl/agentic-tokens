import { createCertificationRecording } from "./certification-recording.js";
import { isLocalVisaApi } from "./europe-config.js";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CERTIFICATION_PURCHASE, CERTIFICATION_PURCHASES, certificationPurchase } from "./certification-purchase.js";
import { certificationServers } from "./certification-servers.js";

async function createLocalRunner(options) {
  const { createCertificationRunner } = await import("../tools/certification-agent/runner.js");
  return createCertificationRunner(options);
}

export function installCertificationRoutes(app, { config, mockConfig, env = process.env, createRunner = createLocalRunner }) {
  const requested = env.AGENTIC_CERTIFICATION_ENABLED === "1";
  const appOrigin = env.AGENTIC_CERTIFICATION_APP_ORIGIN || "http://localhost:3000";
  const origin = new URL(appOrigin);
  if (requested && (!["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
    || !["http:", "https:"].includes(origin.protocol) || origin.origin !== appOrigin)) {
    throw new Error("AGENTIC_CERTIFICATION_APP_ORIGIN must be an exact local browser origin.");
  }
  const localApi = isLocalVisaApi(config.apiUrl);
  const sandboxApi = localApi || ["https://gw-01-sandbox.vgsapi.com", "https://gw-01-sandbox.vgsapi.io"].includes(config.apiUrl);
  const mode = config.vaultEnv === "sandbox" ? "sandbox" : "live";
  const servers = requested ? certificationServers({ mode, appOrigin, env }) : [];
  const matchingEnvironment = mode === "sandbox" ? sandboxApi && config.cmpApiUrl === "https://sandbox.vgsapi.com"
    : config.vaultEnv === "live" && (config.apiUrl === "https://gw-01-live.vgsapi.com" || localApi) && config.cmpApiUrl === "https://vgsapi.com";
  const enabled = requested && !mockConfig && matchingEnvironment
    && Boolean(config.vaultId && env.VGS_CLIENT_ID && env.VGS_CLIENT_SECRET && env.AGENTIC_VISA_EU_CALLBACK_URL);
  const recording = createCertificationRecording({ config, env, enabled });
  let runnerPromise;
  let busy = false;
  let runnerAmount;
  const getRunner = (amount) => {
    const purchase = certificationPurchase(amount);
    if (runnerPromise && runnerAmount !== purchase.amount) {
      throw Object.assign(new Error("The checkout amount changed. Start a new order before preparing payment."), { status: 409 });
    }
    runnerAmount = purchase.amount;
    return runnerPromise ??= Promise.resolve().then(() => createRunner({ purchase }));
  };

  app.use("/api/certification", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    res.set("Access-Control-Allow-Origin", appOrigin);
    if (req.headers.origin && req.headers.origin !== appOrigin) return res.sendStatus(403);
    if (req.headers["sec-fetch-site"] === "cross-site") return res.sendStatus(403);
    if (req.method !== "GET" && (req.headers.origin !== appOrigin || !req.is("application/json"))) {
      return res.sendStatus(403);
    }
    next();
  });

  app.get("/api/certification/config", (_req, res) => res.json({
    enabled, mode, servers, agent: env.AGENTIC_VISA_AGENT || "open-source", ...CERTIFICATION_PURCHASE, purchases: CERTIFICATION_PURCHASES,
    ...(!enabled && { reason: "Configure matching VGS credentials, vault, API, CMP, the approved HTTPS callback, and Google Chrome; enable the local certification runner." }),
  }));

  app.get("/api/certification/recording", (_req, res) => res.json(recording.status()));
  app.post("/api/certification/recording", (req, res) => {
    if (!enabled || !recording.status().available) return res.status(409).json({ error: "Local certification recording is not configured." });
    if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "Set enabled to a boolean." });
    try { res.json(recording.setEnabled(req.body.enabled, req.body.captureMode)); }
    catch { res.status(503).json({ error: "The recording state could not be changed. Check the local recording directory." }); }
  });

  app.get("/api/certification/browser-probe", (req, res) => {
    if (!enabled || typeof req.query.challenge !== "string" || !/^[\da-f-]{36}$/.test(req.query.challenge)) return res.sendStatus(400);
    res.json({ recorderProbe: req.query.challenge });
  });

  for (const operation of ["events", "heartbeat", "finish", "abort"]) {
    app.post(`/api/certification/recording/${operation}`, (req, res) => {
      if (!recording.status().available) return res.sendStatus(409);
      try {
        const method = operation === "events" ? "receive" : operation;
        res.json(recording[method]({ ...req.body, token: req.headers["x-recording-token"] }));
      } catch { res.status(409).json({ error: "The browser recording packet was rejected. Check recording status." }); }
    });
  }

  app.post("/api/certification/preflight", async (_req, res) => {
    if (!enabled) return res.status(409).json({ error: "Certification mode is not configured." });
    res.json({ ready: true });
  });

  app.post("/api/certification/browser/check", async (req, res) => {
    if (!enabled) return res.status(409).json({ error: "Certification mode is not configured." });
    if (busy) return res.status(409).json({ error: "A certification operation is already in progress." });
    busy = true;
    try {
      const purchase = certificationPurchase(req.body?.amount);
      const previous = runnerPromise ? await runnerPromise : null;
      if (previous?.status?.()?.paymentAttempted || (runnerPromise && runnerAmount !== purchase.amount)) {
        if (!previous?.status?.()?.paymentAttempted) await previous?.close?.();
        runnerPromise = undefined;
        runnerAmount = undefined;
      }
      const result = await (await getRunner(purchase.amount)).checkBrowser(req.body);
      if (!result.ready) return res.status(409).json({ ...result, error: result.detail, code: "BROWSER_NOT_READY" });
      res.json(result);
    } catch (error) { res.status(error.status || 503).json({ error: error.status ? error.message : "The local checkout browser could not be checked. No new flow was started." }); }
    finally { busy = false; }
  });

  app.get("/api/certification/status", async (_req, res) => {
    if (!enabled) return res.status(409).json({ error: "Certification mode is not configured." });
    try { res.json(runnerPromise ? (await runnerPromise).status() : { phase: "idle", paymentSubmitted: false }); }
    catch { res.status(503).json({ error: "The local browser runner is unavailable. Check its installation." }); }
  });

  app.post("/api/certification/show", async (_req, res) => {
    if (!enabled) return res.status(409).json({ error: "Certification mode is not configured." });
    if (!runnerPromise) return res.status(409).json({ error: "The merchant checkout tab is not open. No new checkout was started." });
    try { res.json(await (await runnerPromise).show()); }
    catch (error) {
      if (error?.code === "CHECKOUT_NOT_OPEN") {
        return res.status(409).json({ error: "The merchant checkout tab is not open. No new checkout was started." });
      }
      res.status(503).json({ error: "The merchant checkout tab could not be shown. Check whether it is still open." });
    }
  });

  for (const operation of ["prepare", "pay"]) {
    app.post(`/api/certification/${operation}`, async (req, res) => {
      if (!enabled) return res.status(409).json({ error: "Certification mode is not configured." });
      if (busy) return res.status(409).json({ error: "A certification operation is already in progress." });
      busy = true;
      try {
        const runner = await getRunner(req.body?.amount);
        if (operation === "prepare" && ["blocked", "closed"].includes(runner.status().phase)
          && !runner.status().paymentAttempted) await runner.close();
        res.json(await runner[operation](req.body));
      } catch (error) {
        res.status(error.status || 503).json({ error: error.status ? error.message : "The browser operation did not complete. Check runner status before another action." });
      } finally { busy = false; }
    });
  }

  return { enabled: requested, staticRoot: resolve(fileURLToPath(new URL("../client-react/dist", import.meta.url))) };
}
