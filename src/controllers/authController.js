import * as authService from "../services/authService.js";
import * as audit from "../services/auditService.js";
import { prisma } from "../config/db.js";
import { userDto } from "../services/serializers.js";
import { setSessionCookie, clearSessionCookie, cookieName, findValidSession, destroySession } from "../services/sessionService.js";
import { requestContext } from "../utils/context.js";
import { safeEqual } from "../utils/crypto.js";
import { AppError } from "../utils/AppError.js";

export async function register(req, res) {
  const { user, verificationRequired } = await authService.register(req.app.locals.config, req.valid.body, requestContext(req));
  res.status(201).json({ data: { user: userDto(user), verificationRequired } });
}

export async function verifyEmail(req, res) {
  await authService.verifyEmail(req.app.locals.config, req.valid.body.token, requestContext(req));
  res.json({ data: { verified: true } });
}

export async function resendVerification(req, res) {
  await authService.resendVerification(req.app.locals.config, req.valid.body.email, requestContext(req));
  res.status(202).json({ data: { message: "If that account exists and is not verified yet, a new verification email has been sent." } });
}

export async function login(req, res) {
  const cfg = req.app.locals.config;
  const { user, rawToken, csrfToken } = await authService.login(cfg, req.valid.body, requestContext(req));
  setSessionCookie(res, cfg, rawToken);
  res.json({ data: { user: userDto(user), csrfToken } });
}

// The browser asks this on every page load to restore the session ("am I still logged in?").
export function me(req, res) {
  res.json({ data: { user: userDto(req.auth.user), csrfToken: req.auth.session.csrfToken } });
}

// Logout always succeeds from the user's point of view, even if the session had already expired.
export async function logout(req, res) {
  const cfg = req.app.locals.config;
  const found = await findValidSession(req.cookies?.[cookieName(cfg)], cfg);
  if (found) {
    if (!safeEqual(req.get("x-csrf-token") ?? "", found.session.csrfToken)) throw new AppError(403, "CSRF_FAILED", "Security check failed. Please refresh the page and try again.");
    await destroySession(found.session.id);
    await audit.record(prisma, { actorId: found.user.id, action: audit.AUDIT.LOGOUT, entityType: "User", entityId: found.user.id, ip: requestContext(req).ip });
  }
  clearSessionCookie(res, cfg);
  res.json({ data: { loggedOut: true } });
}
