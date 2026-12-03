import express from "express";

export function installVisaLocalRoutes(app, { apiUrl, appOrigin, fetchImpl = fetch }) {
  const upstream = new URL(apiUrl);
  if (!["http:", "https:"].includes(upstream.protocol)
    || !["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(upstream.hostname)
    || upstream.username || upstream.password || upstream.pathname !== "/" || upstream.search || upstream.hash) return false;

  const paths = ["/api/visa-local/agentic-tokens/:tokenId/device-attestations",
    "/api/visa-local/agentic-tokens/:tokenId/otp", "/api/visa-local/agentic-tokens/:tokenId/otp/:identifier(*)"];
  app.post(paths, (req, res, next) => {
    res.set("Cache-Control", "no-store");
    let origin;
    try { origin = new URL(req.headers.origin); } catch { return res.sendStatus(403); }
    if (!["http:", "https:"].includes(origin.protocol) || origin.origin !== req.headers.origin
      || !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
      || origin.host !== req.get("host") || (appOrigin && origin.origin !== appOrigin)
      || req.headers["sec-fetch-site"] === "cross-site") return res.sendStatus(403);
    if (!req.is(["application/vnd.api+json", "application/json"])) return res.sendStatus(415);
    if (!/^Bearer [^\s]+$/.test(req.headers.authorization || "")) return res.sendStatus(401);
    if (!req.params.tokenId || req.params.tokenId.length > 1024
      || [".", ".."].includes(req.params.tokenId) || /[\/\\\s\x00-\x1f]/.test(req.params.tokenId)) {
      return res.status(400).json({ error: "A valid token ID is required." });
    }
    if (req.params.identifier !== undefined && (!req.params.identifier || req.params.identifier.length > 4096
      || /[\s\x00-\x1f]/.test(req.params.identifier))) return res.sendStatus(400);
    next();
  }, express.json({ type: ["application/vnd.api+json", "application/json"] }), async (req, res) => {
    try {
      const operation = req.params.identifier !== undefined ? `otp/${encodeURIComponent(req.params.identifier)}`
        : req.path.endsWith("/device-attestations") ? "device-attestations" : "otp";
      const response = await fetchImpl(`${upstream.origin}/agentic-tokens/${encodeURIComponent(req.params.tokenId)}/${operation}`, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": req.get("content-type"),
          Authorization: req.headers.authorization,
          ...(req.headers["x-vgs-3ds-presentation"] && { "X-VGS-3DS-Presentation": req.headers["x-vgs-3ds-presentation"] }),
          ...(req.headers["x-request-id"] && { "X-Request-ID": req.headers["x-request-id"] }),
          ...(req.headers["x-correlation-id"] && { "X-Correlation-ID": req.headers["x-correlation-id"] }),
        },
        body: JSON.stringify(req.body),
      });
      const body = Buffer.from(await response.arrayBuffer());
      const contentType = response.headers.get("content-type");
      if (contentType) res.set("Content-Type", contentType);
      for (const name of ["x-request-id", "x-correlation-id"]) {
        const value = response.headers.get(name);
        if (value) res.set(name, value);
      }
      res.status(response.status).send(body);
    } catch {
      res.status(502).json({ error: "The local verification API could not be reached. Check the API before retrying verification." });
    }
  });
  return true;
}
