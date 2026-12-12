import supertest from "supertest";
import { prisma } from "../src/config/db.js";
import { createApp } from "../src/app.js";
import { hashPassword } from "../src/services/passwordService.js";
import { seedReferenceData } from "../prisma/referenceData.js";
import { memoryMailer } from "../src/services/mail/index.js";
import { memoryStorage } from "../src/services/storage/index.js";
import * as notifications from "../src/services/notificationService.js";

export const PASSWORD = "Str0ng-test-pass";
let counter = 0;
export const uniqueEmail = (prefix = "user", domain = "example.test") =>
  `${prefix}${Date.now()}${++counter}@${domain}`;

// Wipe every table. The append-only triggers are switched off ONLY here, inside this test helper.
export async function resetDb() {
  await notifications.idle();
  const tables = [
    "AuditLog",
    "RequestHistory",
    "Comment",
    "Document",
    "ServiceRequest",
    "Session",
    "EmailVerificationToken",
    "User",
    "Service",
    "Department",
  ];
  await prisma.$transaction([
    prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" DISABLE TRIGGER USER`),
    prisma.$executeRawUnsafe(
      `ALTER TABLE "RequestHistory" DISABLE TRIGGER USER`,
    ),
    prisma.$executeRawUnsafe(
      `TRUNCATE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`,
    ),
    prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" ENABLE TRIGGER USER`),
    prisma.$executeRawUnsafe(
      `ALTER TABLE "RequestHistory" ENABLE TRIGGER USER`,
    ),
  ]);
  memoryMailer.reset();
  memoryStorage.reset();
}

// Fresh database containing the standard departments/services plus one user per role.
export async function world({ emailDomain = "example.test" } = {}) {
  await resetDb();
  const depts = await seedReferenceData(prisma);
  const make = async (role, name, departmentName) =>
    createUser({
      role,
      name,
      email: uniqueEmail(role.toLowerCase(), emailDomain),
      departmentId: departmentName ? depts[departmentName].id : null,
    });
  const w = {
    depts,
    student: await make("STUDENT", "Fatou Student"),
    student2: await make("STUDENT", "Other Student"),
    registry: await make("STAFF", "Registry Staff", "Registry"),
    finance: await make("STAFF", "Finance Staff", "Finance"),
    ict: await make("STAFF", "ICT Staff", "ICT"),
    admin: await make("ADMIN", "Admin User"),
  };
  w.services = Object.fromEntries(
    (await prisma.service.findMany()).map((s) => [s.name, s]),
  );
  return w;
}

export async function createUser({
  role = "STUDENT",
  name = "Test User",
  email,
  password = PASSWORD,
  departmentId = null,
  verified = true,
  isActive = true,
} = {}) {
  const u = await prisma.user.create({
    data: {
      name,
      email: (email ?? uniqueEmail(role.toLowerCase())).toLowerCase(),
      passwordHash: await hashPassword(password),
      role,
      departmentId,
      isActive,
      emailVerifiedAt: verified ? new Date() : null,
    },
    include: { department: true },
  });
  return u;
}

// A logged-in API client that remembers the cookie and automatically sends the CSRF token.
export async function loginAs(user, app = defaultApp()) {
  const agent = supertest.agent(app);
  const res = await agent
    .post("/api/auth/login")
    .send({ email: user.email, password: PASSWORD });
  if (res.status !== 200)
    throw new Error(
      `login failed for ${user.email}: ${res.status} ${JSON.stringify(res.body)}`,
    );
  const csrf = res.body.data.csrfToken;
  const withCsrf = (r) => r.set("X-CSRF-Token", csrf);
  return {
    user,
    agent,
    csrf,
    get: (url) => agent.get(url),
    post: (url, body) => withCsrf(agent.post(url)).send(body),
    patch: (url, body) => withCsrf(agent.patch(url)).send(body),
    put: (url, body) => withCsrf(agent.put(url)).send(body),
    delete: (url) => withCsrf(agent.delete(url)),
    upload: (url, fields, file) => {
      let r = withCsrf(agent.post(url));
      for (const [k, v] of Object.entries(fields)) r = r.field(k, String(v));
      return file
        ? r.attach("document", file.buffer, {
            filename: file.filename,
            contentType: file.contentType,
          })
        : r;
    },
  };
}

let _app;
export const defaultApp = () => (_app ??= createApp());

// Tiny but REAL file contents (the server checks real file signatures).
export const PDF = {
  buffer: Buffer.from(
    "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
  ),
  filename: "receipt.pdf",
  contentType: "application/pdf",
};
export const PNG = {
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
  filename: "proof.png",
  contentType: "image/png",
};

export async function submitRequest(
  client,
  serviceId,
  details = "I need this document for an application.",
  file,
) {
  const res = await client.upload(
    "/api/requests",
    { serviceId, details },
    file,
  );
  if (res.status !== 201)
    throw new Error(`submit failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

export {
  memoryMailer,
  memoryStorage,
  notifications,
  prisma,
  supertest,
  createApp,
};
