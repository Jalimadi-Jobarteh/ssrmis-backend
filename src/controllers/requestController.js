import * as requests from "../services/requestService.js";
import * as documents from "../services/documentService.js";
import { requestContext } from "../utils/context.js";

export async function create(req, res) {
  const created = await requests.createRequest(req.app.locals.config, req.auth.user, req.valid.body, req.file, requestContext(req));
  res.status(201).json({ data: created });
}
export async function listMine(req, res) { res.json(await requests.listMine(req.auth.user, req.valid.query)); }
export async function get(req, res) { res.json({ data: await requests.getRequest(req.auth.user, req.valid.params.id) }); }
export async function comment(req, res) {
  res.status(201).json({ data: await requests.addComment(req.auth.user, req.valid.params.id, req.valid.body.body) });
}
export async function uploadDocument(req, res) {
  const doc = await documents.uploadToRequest(req.app.locals.config, req.auth.user, req.valid.params.id, req.file, requestContext(req));
  res.status(201).json({ data: doc });
}

export async function downloadDocument(req, res, next) {
  const { id, docId } = req.valid.params;
  const result = await documents.prepareDownload(req.app.locals.config, req.auth.user, id, docId, requestContext(req));
  if (result.url) return res.redirect(302, result.url); // short-lived signed URL from private object storage
  const { stream, doc } = result;
  const ascii = doc.originalName.replace(/[^\x20-\x7e]|["\\]/g, "_");
  res.set({
    "Content-Type": doc.mimeType,
    "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(doc.originalName)}`,
    "Content-Length": String(doc.sizeBytes),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  });
  stream.on("error", next);
  stream.pipe(res);
}
