export async function getCardArt(guid, callVgs, apiUrl) {
  if (typeof guid !== "string" || !/^[A-Za-z0-9]{1,32}$/.test(guid)) {
    return { status: 400, data: { error: "A valid Visa artwork identifier is required." } };
  }
  return callVgs(typeof apiUrl === "function" ? apiUrl() : apiUrl, "GET", `/agentic-tokens/card-art/${guid}`);
}

export function installCardArtRoutes(app, { callVgs, apiUrl }) {
  app.get("/api/card-art", async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const { status, data } = await getCardArt(req.query.guid, callVgs, apiUrl);
      res.status(status).json(data);
    } catch {
      res.status(502).json({ error: "Card artwork is temporarily unavailable." });
    }
  });
}
