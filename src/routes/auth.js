import { Router } from "express";
import * as c from "../controllers/authController.js";
import { validate } from "../middleware/validate.js";
import { authenticate } from "../middleware/auth.js";
import { registerBody, loginBody, verifyEmailBody, resendBody } from "../validators/auth.js";

// Limiters are attached by createApp (they depend on per-app configuration), see app.js.
const router = Router();
router.post("/register", (req, res, next) => req.app.locals.limiters.auth(req, res, next), validate({ body: registerBody }), c.register);
router.post("/verify-email", (req, res, next) => req.app.locals.limiters.auth(req, res, next), validate({ body: verifyEmailBody }), c.verifyEmail);
router.post("/resend-verification", (req, res, next) => req.app.locals.limiters.auth(req, res, next), validate({ body: resendBody }), c.resendVerification);
router.post("/login", (req, res, next) => req.app.locals.limiters.login(req, res, next), validate({ body: loginBody }), c.login);
router.post("/logout", c.logout);
router.get("/me", authenticate, c.me);
export default router;
