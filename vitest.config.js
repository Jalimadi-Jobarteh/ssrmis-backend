import { defineConfig } from "vitest/config";

// Tests run against a REAL PostgreSQL database that is wiped and rebuilt from the migration files.
// It must be a DIFFERENT database from your development one (its name must end in "_test").
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://ssrmis:ssrmis_dev_pw@localhost:5432/ssrmis_test";

export default defineConfig({
  test: {
    globalSetup: ["./tests/globalSetup.js"],
    fileParallelism: false, // test files share one database, so they run one after another
    testTimeout: 20000,
    hookTimeout: 20000,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: TEST_DATABASE_URL,
      FRONTEND_URL: "http://localhost:5173",
      MAIL_DRIVER: "memory",
      STORAGE_DRIVER: "memory",
      REQUIRE_EMAIL_VERIFICATION: "true",
      ALLOWED_EMAIL_DOMAINS: "", // tests must not inherit the domain policy from a developer's .env (policy tests set it explicitly)
      API_RATE_MAX: "100000",
      AUTH_RATE_MAX: "100000",
      LOGIN_RATE_MAX: "100000",
    },
  },
});
