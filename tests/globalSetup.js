// Runs once before all tests: rebuilds the test database from the migration SQL files.
// (Production uses `prisma migrate deploy`, which applies these very same files.)
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { TEST_DATABASE_URL } from "../vitest.config.js";

export default async function setup() {
  const dbName = new URL(TEST_DATABASE_URL).pathname.slice(1);
  if (!dbName.endsWith("_test")) throw new Error(`Refusing to run tests: database "${dbName}" does not end with _test`);
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    const dir = path.resolve("prisma/migrations");
    for (const name of fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isDirectory()).sort()) {
      await client.query(fs.readFileSync(path.join(dir, name, "migration.sql"), "utf8"));
    }
  } finally {
    await client.end();
  }
}
