import { AppError } from "../utils/AppError.js";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

// Browsers ALWAYS attach an Origin header to cross-site POST/PATCH/DELETE requests.
// If it is present and is not one of our own sites, we reject the request. This is a second
// layer of CSRF protection on top of SameSite cookies and the CSRF token.
// (Requests with no Origin come from tools such as curl, not from a victim's browser.)
export const originGuard = (req, _res, next) => {
  if (SAFE.has(req.method)) return next();
  const origin = req.get("origin");
  if (origin && !req.app.locals.config.ALLOWED_ORIGINS.includes(origin)) {
    return next(new AppError(403, "BAD_ORIGIN", "This request came from an untrusted site."));
  }
  next();
};
