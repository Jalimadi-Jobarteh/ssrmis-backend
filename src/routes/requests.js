import { Router } from "express";
import * as c from "../controllers/requestController.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { uploadOne } from "../middleware/upload.js";
import { createRequestBody, commentBody, listQuery, requestIdParams, documentParams } from "../validators/requests.js";

const router = Router();
router.use(requireAuth); // every route below needs a logged-in user (and CSRF token for writes)

// Order matters: "/my" must be declared before "/:id".
router.post("/", requirePermission("request:submit"), uploadOne, validate({ body: createRequestBody }), c.create);
router.get("/my", requirePermission("request:read:own"), validate({ query: listQuery }), c.listMine);
router.get("/:id", requirePermission("request:read:own", "request:read:department"), validate({ params: requestIdParams }), c.get);
router.post("/:id/comments", requirePermission("request:comment:own", "request:comment:department"), validate({ params: requestIdParams, body: commentBody }), c.comment);
router.post("/:id/documents", requirePermission("document:upload:own"), validate({ params: requestIdParams }), uploadOne, c.uploadDocument);
router.get("/:id/documents/:docId/download", requirePermission("document:download:own", "document:download:department"), validate({ params: documentParams }), c.downloadDocument);
export default router;
