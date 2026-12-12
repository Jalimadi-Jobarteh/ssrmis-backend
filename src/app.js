import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import { config as baseConfig } from "./config/env.js";
import { logger } from "./config/logger.js";
import { buildLimiters } from "./middleware/rateLimiters.js";
import { originGuard } from "./middleware/originGuard.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { AppError } from "./utils/AppError.js";
import routes from "./routes/index.js";

// createApp builds the Express application. Tests pass `overrides` to try other configurations
// (for example production cookie settings or a tiny rate limit).
export function createApp(overrides = {}) {
  const cfg = { ...baseConfig, ...overrides };
  const app = express();
  app.locals.config = cfg;
  app.locals.limiters = buildLimiters(cfg);

  app.disable("x-powered-by");
  // "trust proxy" tells Express how many reverse proxies (Vercel, Render) sit in front of it, so
  // req.ip is the REAL visitor and req.protocol reflects the visitor's https connection.
  app.set("trust proxy", cfg.TRUST_PROXY);

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => (!origin || cfg.ALLOWED_ORIGINS.includes(origin) ? cb(null, true) : cb(new AppError(403, "BAD_ORIGIN", "This site is not allowed to use the API."))),
      credentials: true,
    }),
  );
  app.use(cookieParser());
  app.use(express.json({ limit: "100kb" }));

  app.use((req, res, next) => {
    const started = Date.now();
    res.on("finish", () => logger.info({ method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - started, userId: req.auth?.user?.id }, "request"));
    next();
  });

  app.use("/api", (req, res, next) => app.locals.limiters.api(req, res, next));
  app.use("/api", originGuard, routes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
