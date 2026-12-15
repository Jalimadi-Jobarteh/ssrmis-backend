import { describe, it, expect } from "vitest";
import { loadConfig } from "../src/config/env.js";

const validProductionConfig = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://test:test@localhost:5432/ssrmis_test",
  FRONTEND_URL: "https://ssrmis.example.com",
  COOKIE_SECURE: "true",
  ALLOWED_EMAIL_DOMAINS: "utg.edu.gm",
  REQUIRE_EMAIL_VERIFICATION: "true",
  MAIL_DRIVER: "smtp",
  SMTP_HOST: "smtp.example.com",
  STORAGE_DRIVER: "s3",
  S3_BUCKET: "test-bucket",
  S3_ACCESS_KEY_ID: "test-key",
  S3_SECRET_ACCESS_KEY: "test-secret",
};

const validBrevoConfig = {
  ...validProductionConfig,
  MAIL_DRIVER: "brevo",
  BREVO_API_KEY: "test-api-key",
  BREVO_SENDER_EMAIL: "verified@example.com",
  BREVO_SENDER_NAME: "SSRMIS - University of The Gambia",
};

describe("production email domain configuration", () => {
  it("accepts exactly the UTG domain", () => {
    expect(() => loadConfig(validProductionConfig)).not.toThrow();
  });

  it("accepts the UTG domain regardless of letter case", () => {
    expect(() =>
      loadConfig({
        ...validProductionConfig,
        ALLOWED_EMAIL_DOMAINS: "UTG.EDU.GM",
      }),
    ).not.toThrow();
  });

  it("rejects a missing domain setting", () => {
    const config = { ...validProductionConfig };
    delete config.ALLOWED_EMAIL_DOMAINS;

    expect(() => loadConfig(config)).toThrow(/ALLOWED_EMAIL_DOMAINS/);
  });

  it("rejects a blank domain setting", () => {
    expect(() =>
      loadConfig({
        ...validProductionConfig,
        ALLOWED_EMAIL_DOMAINS: "",
      }),
    ).toThrow(/ALLOWED_EMAIL_DOMAINS/);
  });

  it("rejects a different domain", () => {
    expect(() =>
      loadConfig({
        ...validProductionConfig,
        ALLOWED_EMAIL_DOMAINS: "gmail.com",
      }),
    ).toThrow(/ALLOWED_EMAIL_DOMAINS/);
  });

  it("rejects multiple allowed domains", () => {
    expect(() =>
      loadConfig({
        ...validProductionConfig,
        ALLOWED_EMAIL_DOMAINS: "utg.edu.gm,gmail.com",
      }),
    ).toThrow(/ALLOWED_EMAIL_DOMAINS/);
  });

  it("does not impose the production restriction in test mode", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://test:test@localhost:5432/ssrmis_test",
        ALLOWED_EMAIL_DOMAINS: "",
      }),
    ).not.toThrow();
  });
});

describe("production Brevo email configuration", () => {
  it("accepts Brevo when all required settings are supplied", () => {
    expect(() => loadConfig(validBrevoConfig)).not.toThrow();
  });

  it("rejects Brevo when the API key is missing", () => {
    const config = { ...validBrevoConfig };
    delete config.BREVO_API_KEY;

    expect(() => loadConfig(config)).toThrow(/BREVO_API_KEY/);
  });
  it("rejects Brevo when the sender name is missing", () => {
    const config = { ...validBrevoConfig };
    delete config.BREVO_SENDER_NAME;

    expect(() => loadConfig(config)).toThrow(/BREVO_SENDER_NAME/);
  });

  it("rejects Brevo when the sender email is missing", () => {
    const config = { ...validBrevoConfig };
    delete config.BREVO_SENDER_EMAIL;

    expect(() => loadConfig(config)).toThrow(/BREVO_SENDER_EMAIL/);
  });
});
