import { getCardArt } from "../../server/card-art.js";
import { callVgs, config } from "../../server/vgs.js";
import { json, wrap } from "./_lib.js";

export default wrap(async function handler(req) {
  if (req.method !== "GET") return json(405, { error: "Use GET to retrieve card artwork." });
  const params = new URL(req.url).searchParams;
  try {
    const guid = params.getAll("guid");
    const { status, data } = await getCardArt(guid.length === 1 ? guid[0] : null, callVgs, config.apiUrl);
    const response = json(status, data);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch {
    return json(502, { error: "Card artwork is temporarily unavailable." });
  }
});
