// Run with:  npm run db:seed
//
// ALWAYS (safe for production): creates the departments and services.
// OPTIONAL: creates the first administrator if you set ADMIN_EMAIL and ADMIN_PASSWORD.
// DEVELOPMENT ONLY: creates demo accounts and sample requests if SEED_DEMO_DATA=true and DEMO_PASSWORD is set.
// No password is written in this file. They all come from environment variables.
import "dotenv/config";
import { prisma } from "../src/config/db.js";
import { config } from "../src/config/env.js";
import { hashPassword } from "../src/services/passwordService.js";
import { passwordPolicy } from "../src/validators/auth.js";
import { seedReferenceData } from "./referenceData.js";
import * as audit from "../src/services/auditService.js";

function requireStrong(password, label) {
  const r = passwordPolicy.safeParse(password);
  if (!r.success) throw new Error(`${label} does not satisfy the password policy: ${r.error.issues[0].message}`);
}

async function createUserIfMissing(db, { name, email, password, role, departmentId = null }) {
  email = email.trim().toLowerCase();
  const existing = await db.user.findUnique({ where: { email } });
  if (existing) return { user: existing, created: false }; // never overwrite an existing account or password
  const user = await db.user.create({ data: { name, email, role, departmentId, passwordHash: await hashPassword(password), emailVerifiedAt: new Date() } });
  await audit.record(db, { actorId: null, action: audit.AUDIT.SYSTEM_SEED, entityType: "User", entityId: user.id, metadata: { role, email } });
  return { user, created: true };
}

async function main() {
  const depts = await seedReferenceData(prisma);
  console.log(`Departments and services ready (${Object.keys(depts).length} departments).`);

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    requireStrong(process.env.ADMIN_PASSWORD, "ADMIN_PASSWORD");
    const { created } = await createUserIfMissing(prisma, { name: process.env.ADMIN_NAME || "System Administrator", email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD, role: "ADMIN" });
    console.log(created ? `Administrator created: ${process.env.ADMIN_EMAIL}` : "Administrator already exists, left unchanged.");
  } else {
    console.log("ADMIN_EMAIL / ADMIN_PASSWORD not set: no administrator created.");
  }

  if (process.env.SEED_DEMO_DATA === "true") {
    if (config.isProd) throw new Error("Refusing to create demo data in production.");
    const pw = process.env.DEMO_PASSWORD;
    if (!pw) throw new Error("SEED_DEMO_DATA=true needs DEMO_PASSWORD in your .env");
    requireStrong(pw, "DEMO_PASSWORD");
    const make = (name, email, role, dept) => createUserIfMissing(prisma, { name, email, password: pw, role, departmentId: dept ? depts[dept].id : null });
    const { user: student } = await make("Demo Student", "student@demo.ssrmis.test", "STUDENT");
    const { user: registry } = await make("Demo Registry Staff", "registry@demo.ssrmis.test", "STAFF", "Registry");
    await make("Demo Finance Staff", "finance@demo.ssrmis.test", "STAFF", "Finance");
    const { user: ict } = await make("Demo ICT Staff", "ict@demo.ssrmis.test", "STAFF", "ICT");
    await make("Demo Student Affairs Staff", "studentaffairs@demo.ssrmis.test", "STAFF", "Student Affairs");
    await make("Demo Administrator", "admin@demo.ssrmis.test", "ADMIN");

    if ((await prisma.serviceRequest.count({ where: { studentId: student.id } })) === 0) {
      const svc = Object.fromEntries((await prisma.service.findMany()).map((s) => [s.name, s]));
      const mk = async (service, details, steps) => {
        const s = svc[service];
        const r = await prisma.serviceRequest.create({ data: { studentId: student.id, serviceId: s.id, departmentId: s.departmentId, details } });
        await prisma.requestHistory.create({ data: { requestId: r.id, toStatus: "SUBMITTED", changedById: student.id } });
        let from = "SUBMITTED";
        for (const [to, by, note] of steps) {
          await prisma.requestHistory.create({ data: { requestId: r.id, fromStatus: from, toStatus: to, changedById: by.id, note } });
          await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: to, assignedStaffId: by.id } });
          from = to;
        }
        await audit.record(prisma, { actorId: student.id, action: audit.AUDIT.REQUEST_SUBMITTED, entityType: "ServiceRequest", entityId: r.id, metadata: { demo: true } });
      };
      await mk("Transcript request", "Official transcript for a masters application.", []);
      await mk("ICT support", "I cannot log in to the student portal.", [["IN_PROGRESS", ict, null]]);
      console.log("Demo accounts and sample requests created (development only).");
    }
  }
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e.message); await prisma.$disconnect(); process.exit(1); });
