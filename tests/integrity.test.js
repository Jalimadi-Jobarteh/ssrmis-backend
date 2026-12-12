import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import supertest from "supertest";
import { world, loginAs, submitRequest, createUser, createApp, prisma, memoryStorage, memoryMailer, notifications, PDF, PASSWORD } from "./helpers.js";

// Lets a test make the audit step fail on purpose, to prove the surrounding transaction rolls back.
vi.mock("../src/services/auditService.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, record: (db, data) => (globalThis.__failAuditFor === data.action ? Promise.reject(new Error("simulated audit failure")) : real.record(db, data)) };
});

let w, s;
beforeEach(async () => { w = await world(); s = await loginAs(w.student); globalThis.__failAuditFor = null; });
afterEach(() => { globalThis.__failAuditFor = null; });

const counts = async () => ({
  requests: await prisma.serviceRequest.count(), history: await prisma.requestHistory.count(),
  documents: await prisma.document.count(), audits: await prisma.auditLog.count({ where: { action: "REQUEST_SUBMITTED" } }),
});

describe("transactions: all-or-nothing", () => {
  it("if the audit entry fails, the request AND its history AND its document are all rolled back, and the stored file is removed", async () => {
    globalThis.__failAuditFor = "REQUEST_SUBMITTED";
    const res = await s.upload("/api/requests", { serviceId: w.services["ICT support"].id, details: "This must not be half saved." }, PDF);
    expect(res.status).toBe(500);
    expect(res.body.error.message).not.toMatch(/simulated/); // internals are not leaked
    expect(await counts()).toEqual({ requests: 0, history: 0, documents: 0, audits: 0 });
    expect(memoryStorage.objects.size).toBe(0); // no orphan file left in storage
    await notifications.idle();
    expect(memoryMailer.outbox).toHaveLength(0); // and no email claims success
  });

  it("if a LATER step fails inside the transaction (history insert), the already-inserted request is rolled back", async () => {
    // Make PostgreSQL itself reject inserts into RequestHistory, after the request row was inserted.
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_fail_history() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated history failure'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_fail_history BEFORE INSERT ON "RequestHistory" FOR EACH ROW EXECUTE FUNCTION test_fail_history()`);
    try {
      const res = await s.upload("/api/requests", { serviceId: w.services["ICT support"].id, details: "History insert will fail." }, PDF);
      expect(res.status).toBe(500);
      expect(await counts()).toEqual({ requests: 0, history: 0, documents: 0, audits: 0 });
      expect(memoryStorage.objects.size).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER test_fail_history ON "RequestHistory"`);
    }
    // and the system works normally again afterwards
    expect((await submitRequest(s, w.services["ICT support"].id)).history).toHaveLength(1);
  });

  it("a failed status audit leaves the status, history and assignment untouched", async () => {
    const reg = await loginAs(w.registry);
    const r = await submitRequest(s, w.services["Transcript request"].id);
    globalThis.__failAuditFor = "REQUEST_STATUS_CHANGED";
    const res = await reg.patch(`/api/staff/requests/${r.id}/status`, { status: "IN_PROGRESS" });
    expect(res.status).toBe(500);
    globalThis.__failAuditFor = null;
    const row = await prisma.serviceRequest.findUnique({ where: { id: r.id } });
    expect(row).toMatchObject({ status: "SUBMITTED", assignedStaffId: null });
    expect(await prisma.requestHistory.count({ where: { requestId: r.id } })).toBe(1);
    expect((await reg.patch(`/api/staff/requests/${r.id}/status`, { status: "IN_PROGRESS" })).status).toBe(200); // and it still works afterwards
  });

  it("a failed role-change audit leaves the user's role unchanged", async () => {
    const a = await loginAs(w.admin);
    globalThis.__failAuditFor = "USER_ROLE_CHANGED";
    expect((await a.patch(`/api/admin/users/${w.student2.id}/role`, { role: "STAFF", departmentId: w.depts["ICT"].id })).status).toBe(500);
    expect((await prisma.user.findUnique({ where: { id: w.student2.id } })).role).toBe("STUDENT");
  });

  it("a failed registration audit creates no user and no verification token", async () => {
    globalThis.__failAuditFor = "USER_REGISTERED";
    const res = await supertest(createApp()).post("/api/auth/register").send({ name: "Half Saved", email: "half@example.test", password: "Valid-pass-123", confirmPassword: "Valid-pass-123" });
    expect(res.status).toBe(500);
    expect(await prisma.user.count({ where: { email: "half@example.test" } })).toBe(0);
    expect(await prisma.emailVerificationToken.count()).toBe(0);
  });
});

describe("database constraints (enforced by PostgreSQL itself)", () => {
  const sql = (q) => prisma.$executeRawUnsafe(q);

  it("foreign keys reject orphans", async () => {
    await expect(sql(`INSERT INTO "Comment"("requestId","authorId","body") VALUES (999999, '${w.student.id}', 'x')`)).rejects.toThrow(/foreign key|violates/i);
    await expect(prisma.serviceRequest.create({ data: { studentId: "nope", serviceId: w.services["ICT support"].id, departmentId: w.depts["ICT"].id, details: "x" } })).rejects.toThrow();
  });

  it("important rows cannot be deleted while they are referenced (ON DELETE RESTRICT)", async () => {
    const r = await submitRequest(s, w.services["ICT support"].id);
    await expect(prisma.user.delete({ where: { id: w.student.id } })).rejects.toThrow();
    await expect(prisma.serviceRequest.delete({ where: { id: r.id } })).rejects.toThrow();
    await expect(prisma.department.delete({ where: { id: w.depts["ICT"].id } })).rejects.toThrow();
    await expect(prisma.service.delete({ where: { id: w.services["ICT support"].id } })).rejects.toThrow();
  });

  it("a STAFF user must have a department; students and admins must not", async () => {
    await expect(sql(`UPDATE "User" SET "role"='STAFF', "departmentId"=NULL WHERE id='${w.student.id}'`)).rejects.toThrow(/role_department_consistent/);
    await expect(sql(`UPDATE "User" SET "departmentId"=${w.depts["ICT"].id} WHERE id='${w.student.id}'`)).rejects.toThrow(/role_department_consistent/);
  });

  it("emails must be lowercase and unique; documents must respect the size limit", async () => {
    await expect(sql(`UPDATE "User" SET "email"='UPPER@EXAMPLE.TEST' WHERE id='${w.student.id}'`)).rejects.toThrow(/email_lowercase/);
    await expect(sql(`UPDATE "User" SET "email"='${w.student2.email}' WHERE id='${w.student.id}'`)).rejects.toThrow(/duplicate|unique/i);
    const r = await submitRequest(s, w.services["ICT support"].id);
    await expect(sql(`INSERT INTO "Document"("id","requestId","uploadedById","originalName","storageKey","mimeType","sizeBytes") VALUES ('d1',${r.id},'${w.student.id}','a.pdf','documents/k.pdf','application/pdf',99999999)`)).rejects.toThrow(/size_limit/);
  });

  it("invalid enum values are rejected", async () => {
    const r = await submitRequest(s, w.services["ICT support"].id);
    await expect(sql(`UPDATE "ServiceRequest" SET "status"='DONE' WHERE id=${r.id}`)).rejects.toThrow(/enum/i);
  });
});

describe("audit logs and request history are append-only", () => {
  const sql = (q) => prisma.$executeRawUnsafe(q);
  beforeEach(async () => { await submitRequest(s, w.services["ICT support"].id); });

  it("the database refuses UPDATE, DELETE and TRUNCATE on AuditLog", async () => {
    await expect(sql(`UPDATE "AuditLog" SET "action"='TAMPERED'`)).rejects.toThrow(/append-only/);
    await expect(sql(`DELETE FROM "AuditLog"`)).rejects.toThrow(/append-only/);
    await expect(sql(`TRUNCATE "AuditLog" CASCADE`)).rejects.toThrow(/append-only/);
    expect(await prisma.auditLog.count({ where: { action: "TAMPERED" } })).toBe(0);
    expect(await prisma.auditLog.count()).toBeGreaterThan(0);
  });
  it("the same protection covers the request status history", async () => {
    await expect(sql(`UPDATE "RequestHistory" SET "note"='tampered'`)).rejects.toThrow(/append-only/);
    await expect(sql(`DELETE FROM "RequestHistory"`)).rejects.toThrow(/append-only/);
  });
  it("Prisma's own update/delete calls are refused too", async () => {
    const row = await prisma.auditLog.findFirst();
    await expect(prisma.auditLog.update({ where: { id: row.id }, data: { action: "X" } })).rejects.toThrow();
    await expect(prisma.auditLog.deleteMany({})).rejects.toThrow();
  });
});

describe("notification failures never break or fake anything", () => {
  it("when the email provider is down the request is still saved, and the failure is audited (no personal data)", async () => {
    const broken = createApp({ MAIL_DRIVER: "smtp", SMTP_HOST: "127.0.0.1", SMTP_PORT: 1, STORAGE_DRIVER: "memory", API_RATE_MAX: 99999, AUTH_RATE_MAX: 99999, LOGIN_RATE_MAX: 99999 });
    const c = await loginAs(w.student, broken);
    const res = await c.post("/api/requests", { serviceId: w.services["ICT support"].id, details: "Email provider is down but I still need help." });
    expect(res.status).toBe(201);
    await notifications.idle();
    expect(await prisma.serviceRequest.count()).toBe(1);
    const failure = await prisma.auditLog.findFirst({ where: { action: "NOTIFICATION_FAILED" } });
    expect(failure).toMatchObject({ entityType: "ServiceRequest", entityId: String(res.body.data.id) });
    expect(JSON.stringify(failure)).not.toContain(w.student.email);
  });
});
