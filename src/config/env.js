// Reads and VALIDATES environment variables once, at startup.
// If something important is missing or unsafe the server refuses to start,
// which is much better than running with a silent misconfiguration.
import dotenv from "dotenv";
import { z } from "zod";

dotenv.config({ quiet: true });

const bool = (def) =>
  z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? def : v === "true"));
const csv = z
  .string()
  .optional()
  .transform((v) =>
    v
      ? v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
  );

const schema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().int().positive().default(5000),
    LOG_LEVEL: z.string().default("info"),
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),

    // The PUBLIC address users type in the browser (the Vercel URL in production).
    FRONTEND_URL: z.string().url().default("http://localhost:5173"),
    // Extra browser origins allowed to call the API. FRONTEND_URL is always allowed.
    ALLOWED_ORIGINS: csv,
    // How many reverse proxies sit in front of Express (Vercel + Render = 2). See docs.
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).optional(),

    COOKIE_SECURE: bool(undefined),
    SESSION_ABSOLUTE_HOURS: z.coerce.number().positive().default(12),
    SESSION_IDLE_MINUTES: z.coerce.number().positive().default(60),

    // Registration policy. Empty list = any valid email address is accepted.
    ALLOWED_EMAIL_DOMAINS: csv,
    REQUIRE_EMAIL_VERIFICATION: bool(true),
    EMAIL_VERIFICATION_TTL_HOURS: z.coerce.number().positive().default(24),

    API_RATE_MAX: z.coerce.number().int().positive().default(600),
    AUTH_RATE_MAX: z.coerce.number().int().positive().default(30),
    LOGIN_RATE_MAX: z.coerce.number().int().positive().default(5),
    RATE_LIMIT_WINDOW_MINUTES: z.coerce.number().positive().default(15),

    MAIL_DRIVER: z
      .enum(["console", "smtp", "brevo", "memory"])
      .default("console"),
    MAIL_FROM: z.string().default("SSRMIS <no-reply@localhost>"),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: bool(false),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    BREVO_API_KEY: z.string().optional(),
    BREVO_SENDER_EMAIL: z.string().email().optional(),
    BREVO_SENDER_NAME: z.string().optional(),

    STORAGE_DRIVER: z.enum(["local", "s3", "memory"]).default("local"),
    STORAGE_LOCAL_DIR: z.string().default("./storage-private"),
    S3_BUCKET: z.string().optional(),
    S3_REGION: z.string().default("auto"),
    S3_ENDPOINT: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_FORCE_PATH_STYLE: bool(false),
    SIGNED_URL_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(10)
      .max(900)
      .default(60),
  })
  .superRefine((e, ctx) => {
    const bad = (path, message) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (e.STORAGE_DRIVER === "s3") {
      for (const k of [
        "S3_BUCKET",
        "S3_ACCESS_KEY_ID",
        "S3_SECRET_ACCESS_KEY",
      ]) {
        if (!e[k]) bad(k, `${k} is required when STORAGE_DRIVER=s3`);
      }
    }
    if (e.MAIL_DRIVER === "smtp" && !e.SMTP_HOST) {
      bad("SMTP_HOST", "SMTP_HOST is required when MAIL_DRIVER=smtp");
    }

    if (e.MAIL_DRIVER === "brevo") {
      if (!e.BREVO_API_KEY)
        bad(
          "BREVO_API_KEY",
          "BREVO_API_KEY is required when MAIL_DRIVER=brevo",
        );
      if (!e.BREVO_SENDER_EMAIL)
        bad(
          "BREVO_SENDER_EMAIL",
          "A valid BREVO_SENDER_EMAIL is required when MAIL_DRIVER=brevo",
        );
      if (!e.BREVO_SENDER_NAME?.trim())
        bad(
          "BREVO_SENDER_NAME",
          "BREVO_SENDER_NAME is required when MAIL_DRIVER=brevo",
        );
    }
    if (e.NODE_ENV === "production") {
      const productionDomains = e.ALLOWED_EMAIL_DOMAINS.map((d) =>
        d.trim().toLowerCase().replace(/^@/, ""),
      ).filter(Boolean);

      if (
        productionDomains.length !== 1 ||
        productionDomains[0] !== "utg.edu.gm"
      ) {
        bad(
          "ALLOWED_EMAIL_DOMAINS",
          "production must allow exactly utg.edu.gm",
        );
      }
      if (e.COOKIE_SECURE === false)
        bad("COOKIE_SECURE", "must not be false in production");
      if (!e.FRONTEND_URL.startsWith("https://"))
        bad("FRONTEND_URL", "must be https:// in production");
      if (e.STORAGE_DRIVER !== "s3")
        bad(
          "STORAGE_DRIVER",
          "production needs STORAGE_DRIVER=s3 (hosted disks are wiped on redeploy)",
        );
      if (
        !["smtp", "brevo"].includes(e.MAIL_DRIVER) &&
        e.REQUIRE_EMAIL_VERIFICATION
      ) {
        bad(
          "MAIL_DRIVER",
          "production with email verification needs MAIL_DRIVER=smtp or brevo",
        );
      }
    }
  });

export function loadConfig(source = process.env) {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map(
      (i) => `  - ${i.path.join(".")}: ${i.message}`,
    );
    throw new Error(`Invalid environment configuration:\n${lines.join("\n")}`);
  }
  const e = parsed.data;
  const isProd = e.NODE_ENV === "production";
  const frontendOrigin = new URL(e.FRONTEND_URL).origin;
  return {
    ...e,
    isProd,
    FRONTEND_URL: frontendOrigin,
    ALLOWED_ORIGINS: [...new Set([frontendOrigin, ...e.ALLOWED_ORIGINS])],
    TRUST_PROXY: e.TRUST_PROXY ?? (isProd ? 2 : 0),
    COOKIE_SECURE: e.COOKIE_SECURE ?? isProd,
  };
}

export const config = loadConfig();
