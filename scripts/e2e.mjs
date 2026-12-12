// Helper for the FRONTEND end-to-end tests (frontend: npm run test:e2e). Not used in production.
//   node scripts/e2e.mjs reset            rebuild the test database and create users
//   node scripts/e2e.mjs query "<SQL>"    run one SQL statement, print rows as JSON
// It refuses to touch any database whose name does not end with "_test".
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";
import { hashPassword } from "../src/services/passwordService.js";
import { DEPARTMENTS, SERVICES } from "../prisma/referenceData.js";

export const E2E_PASSWORD = "E2e-Test-Pass-1";
const url = process.env.E2E_DATABASE_URL ?? "postgresql://ssrmis:ssrmis_dev_pw@localhost:5432/ssrmis_test";
if (!new URL(url).pathname.slice(1).endsWith("_test")) throw new Error("Refusing: database name must end with _test");

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const [cmd, sql] = process.argv.slice(2);
  if (cmd === "query") {
    const res = await client.query(sql);
    console.log(JSON.stringify(res.rows));
  } else if (cmd === "reset") {
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    const dir = path.resolve("prisma/migrations");
    for (const n of fs.readdirSync(dir).filter((x) => fs.statSync(path.join(dir, x)).isDirectory()).sort()) {
      await client.query(fs.readFileSync(path.join(dir, n, "migration.sql"), "utf8"));
    }
    const dept = {};
    for (const name of DEPARTMENTS) dept[name] = (await client.query(`INSERT INTO "Department"("name","updatedAt") VALUES ($1, now()) RETURNING id`, [name])).rows[0].id;
    for (const s of SERVICES) await client.query(`INSERT INTO "Service"("name","description","departmentId","updatedAt") VALUES ($1,$2,$3, now())`, [s.name, s.description, dept[s.department]]);
    const hash = await hashPassword(E2E_PASSWORD);
    const users = [
      ["Fatou Student", "student@e2e.test", "STUDENT", null], ["Other Student", "student2@e2e.test", "STUDENT", null],
      ["Ebrima Registry", "registry@e2e.test", "STAFF", "Registry"], ["Isatou Finance", "finance@e2e.test", "STAFF", "Finance"],
      ["Lamin ICT", "ict@e2e.test", "STAFF", "ICT"], ["Admin User", "admin@e2e.test", "ADMIN", null],
    ];
    for (const [name, email, role, d] of users) {
      await client.query(`INSERT INTO "User"("id","name","email","passwordHash","role","departmentId","emailVerifiedAt","updatedAt") VALUES ($1,$2,$3,$4,$5,$6, now(), now())`, [crypto.randomUUID(), name, email, hash, role, d ? dept[d] : null]);
    }
    console.log("reset ok");
  } else {
    throw new Error("usage: reset | query <sql>");
  }
} finally {
  await client.end();
}
