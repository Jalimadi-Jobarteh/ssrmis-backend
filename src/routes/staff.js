import { Router } from "express";
import * as c from "../controllers/staffController.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { listQuery, statusBody, requestIdParams } from "../validators/requests.js";

const router = Router();
router.use(requireAuth);
router.get("/requests", requirePermission("request:read:department"), validate({ query: listQuery }), c.queue);
router.patch("/requests/:id/status", requirePermission("request:process"), validate({ params: requestIdParams, body: statusBody }), c.changeStatus);
export default router;
