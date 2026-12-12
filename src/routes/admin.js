import { Router } from "express";
import * as c from "../controllers/adminController.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import * as v from "../validators/admin.js";

const router = Router();
router.use(requireAuth);

router.get("/dashboard", requirePermission("admin:dashboard"), c.dashboard);
router.get("/audit-logs", requirePermission("admin:audit"), validate({ query: v.auditQuery }), c.auditLogs);

router.get("/users", requirePermission("admin:users"), validate({ query: v.usersQuery }), c.listUsers);
router.patch("/users/:id/role", requirePermission("admin:users"), validate({ params: v.userIdParams, body: v.roleBody }), c.changeRole);
router.patch("/users/:id/department", requirePermission("admin:users"), validate({ params: v.userIdParams, body: v.userDepartmentBody }), c.changeDepartment);
router.patch("/users/:id/status", requirePermission("admin:users"), validate({ params: v.userIdParams, body: v.userStatusBody }), c.setActive);

router.get("/departments", requirePermission("admin:departments"), c.listDepartments);
router.post("/departments", requirePermission("admin:departments"), validate({ body: v.departmentCreateBody }), c.createDepartment);
router.patch("/departments/:id", requirePermission("admin:departments"), validate({ params: v.numericIdParams, body: v.departmentUpdateBody }), c.updateDepartment);

router.get("/services", requirePermission("admin:services"), c.listServices);
router.post("/services", requirePermission("admin:services"), validate({ body: v.serviceCreateBody }), c.createService);
router.patch("/services/:id", requirePermission("admin:services"), validate({ params: v.numericIdParams, body: v.serviceUpdateBody }), c.updateService);

// Monitoring is READ-ONLY except for "reopen". There is deliberately no admin route to approve, reject or comment.
router.get("/requests", requirePermission("request:monitor"), validate({ query: v.adminRequestsQuery }), c.listRequests);
router.get("/requests/:id", requirePermission("request:monitor"), validate({ params: v.numericIdParams }), c.getRequest);
router.post("/requests/:id/reopen", requirePermission("request:reopen"), validate({ params: v.numericIdParams, body: v.reopenBody }), c.reopen);

// NOTE: the audit log has GET only. PUT/PATCH/DELETE on it simply do not exist (404).
export default router;
