import * as requests from "../services/requestService.js";
import { requestContext } from "../utils/context.js";

export async function queue(req, res) { res.json(await requests.listForStaff(req.auth.user, req.valid.query)); }
export async function changeStatus(req, res) {
  res.json({ data: await requests.changeStatus(req.app.locals.config, req.auth.user, req.valid.params.id, req.valid.body, requestContext(req)) });
}
