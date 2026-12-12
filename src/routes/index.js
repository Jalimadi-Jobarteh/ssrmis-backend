import { Router } from "express";
import { prisma } from "../config/db.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { listServices } from "../services/adminCatalog.js";
import { MAX_UPLOAD_BYTES } from "../services/documentService.js";
import authRoutes from "./auth.js";
import requestRoutes from "./requests.js";
import staffRoutes from "./staff.js";
import adminRoutes from "./admin.js";

const router = Router();

router.get("/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok" });
  } catch {
    res.status(503).json({ status: "unavailable" });
  }
});

// Public settings the login/registration screens need (nothing secret).
router.get("/config", (req, res) => {
  const cfg = req.app.locals.config;
  res.json({ data: { allowedEmailDomains: cfg.ALLOWED_EMAIL_DOMAINS, emailVerificationRequired: cfg.REQUIRE_EMAIL_VERIFICATION, maxUploadBytes: MAX_UPLOAD_BYTES, allowedUploadTypes: ["application/pdf", "image/jpeg", "image/png"] } });
});

router.use("/auth", authRoutes);

// The list of services a student can choose from (active services only).
router.get("/services", requireAuth, async (_req, res) => {
  res.json({ data: await listServices({ onlyActive: true }) });
});

router.use("/requests", requestRoutes);
router.use("/staff", staffRoutes);
router.use("/admin", adminRoutes);

export default router;
