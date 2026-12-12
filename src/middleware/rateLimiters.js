import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { AppError } from "../utils/AppError.js";

// Counters live in memory, which is fine for ONE server instance (our deployment).
// With several instances you would move the counters to Redis.
const handler = (_req, _res, next) => next(new AppError(429, "RATE_LIMITED", "Too many attempts. Please wait a few minutes and try again."));

export function buildLimiters(cfg) {
  const windowMs = cfg.RATE_LIMIT_WINDOW_MINUTES * 60 * 1000;
  const common = { windowMs, standardHeaders: "draft-7", legacyHeaders: false, handler };
  return {
    // General protection for every API call, per client IP.
    api: rateLimit({ ...common, limit: cfg.API_RATE_MAX }),
    // register / verify / resend: per client IP.
    auth: rateLimit({ ...common, limit: cfg.AUTH_RATE_MAX }),
    // Login: counted per (IP + email) so one person guessing one account is slowed down,
    // without letting an attacker lock everybody out. Successful logins are not counted.
    login: rateLimit({
      ...common,
      limit: cfg.LOGIN_RATE_MAX,
      skipSuccessfulRequests: true,
      keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String(req.body?.email ?? "").toLowerCase().slice(0, 254)}`,
    }),
  };
}
