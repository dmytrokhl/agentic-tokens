import { getAccessToken } from "../../server/vgs.js";
import { json, wrap } from "./_lib.js";

export default wrap(async () => {
  const token = await getAccessToken();
  const response = json(200, { access_token: token });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
});
