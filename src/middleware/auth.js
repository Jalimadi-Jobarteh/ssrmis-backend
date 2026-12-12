import { unauthenticated, forbidden, AppError } from "../utils/AppError.js";
import { safeEqual } from "../utils/crypto.js";
import { cookieName, findValidSession, clearSessionCookie } from "../services/sessionService.js";
import { can } from "../config/permissions.js";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

// Step 1: WHO is calling? Look up the session cookie in the database.
// The user's role and department always come from the DB row, never from anything the browser sent.
export async function authenticate(req, res, next) {
  try {
    const cfg = req.app.locals.config;
    const raw = req.cookies?.[cookieName(cfg)];
    if (!raw) throw unauthenticated();
    const found = await findValidSession(raw, cfg);
    if (!found) {
      clearSessionCookie(res, cfg);
      throw unauthenticated("Your session has expired. Please log in again.", "SESSION_EXPIRED");
    }
    req.auth = found;
    next();
  } catch (e) { next(e); }
}

// Step 2: CSRF. A website an attacker controls can make your browser SEND your cookie, but it cannot
// READ our API responses, so it cannot know your CSRF token. Every state-changing request must carry it.
export function csrfProtection(req, _res, next) {
  if (SAFE.has(req.method)) return next();
  if (!safeEqual(req.get("x-csrf-token") ?? "", req.auth.session.csrfToken)) {
    return next(new AppError(403, "CSRF_FAILED", "Security check failed. Please refresh the page and try again."));
  }
  next();
}

export const requireAuth = [authenticate, csrfProtection];

// Step 3: MAY they do it? Checks the role's permission list.
export const requirePermission = (...permissions) => (req, _res, next) => {
  if (permissions.some((p) => can(req.auth.user, p))) return next();
  next(forbidden());
};
