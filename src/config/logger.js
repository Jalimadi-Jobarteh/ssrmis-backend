import pino from "pino";
import { config } from "./env.js";

// Secrets must never reach the logs, even by accident.
export const logger = pino({
  level: config.NODE_ENV === "test" ? "silent" : config.LOG_LEVEL,
  redact: {
    paths: ["req.headers.cookie", "req.headers.authorization", "*.password", "*.passwordHash", "*.token", "*.csrfToken", "*.SMTP_PASS", "*.S3_SECRET_ACCESS_KEY"],
    censor: "[redacted]",
  },
});
