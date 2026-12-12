import { describe, it, expect, beforeEach } from "vitest";
import { world, loginAs, submitRequest, createUser, prisma, memoryMailer, notifications, PDF } from "./helpers.js";
import * as adminUsers from "../src/services/adminUsers.js";
import { config } from "../src/config/env.js";

let w, a, s;
beforeEach(async () => { w = await world(); a = await loginAs(w.admin); s = await loginAs(w.student); });
const svc = (n) => w.services[n].id;
const status = (c, id, st, note) => c.patch(`/api/staff/requests/${id}/status`, { status: st, note });

describe("dashboard", () => {
  it("statistics are computed from the real records", async () => {
    const reg = await loginAs(w.registry), fin = await loginAs(w.finance);
    const t1 = await submitRequest(s, svc("Transcript request"));
    const t2 = await submitRequest(s, svc("Transcript request"));
    const f1 = await submitRequest(s, svc("Fee clearance"));
    await submitRequest(s, svc("ICT support"));
    await status(reg, t1.id, "IN_PROGRESS"); await status(reg, t1.id, "APPROVED", "ok");
    await status(reg, t2.id, "IN_PROGRESS"); await status(reg, t2.id, "REJECTED", "no");
    await status(fin, f1.id, "IN_PROGRESS");
    const d = (await a.get("/api/admin/dashboard")).body.data;
    expect(d.totals).toEqual({ total: 4, outstanding: 2, approved: 1, rejected: 1 });
    expect(d.byStatus).toEqual({ SUBMITTED: 1, IN_PROGRESS: 1, MORE_INFO_NEEDED: 0, APPROVED: 1, REJECTED: 1 });
    expect(d.byService.find((x) => x.name === "Transcript request").count).toBe(2);
    expect(d.byService.find((x) => x.name === "Complaint").count).toBe(0);
    expect(d.byDepartment.find((x) => x.name === "Registry")).toMatchObject({ total: 2, outstanding: 0 });
    expect(d.byDepartment.find((x) => x.name === "Finance")).toMatchObject({ total: 1, outstanding: 1 });
    expect(d.users).toEqual({ students: 2, staff: 3, admins: 1 });
  });
  it("an empty system returns zeros, not errors", async () => {
    const d = (await a.get("/api/admin/dashboard")).body.data;
    expect(d.totals).toEqual({ total: 0, outstanding: 0, approved: 0, rejected: 0 });
  });
});

describe("All requests (monitoring)", () => {
  it("lists, searches, filters and inspects requests across ALL departments", async () => {
    const r1 = await submitRequest(s, svc("Transcript request"), "Need transcript for visa");
    await submitRequest(s, svc("Fee clearance"), "Fee clearance please");
    await submitRequest(await loginAs(w.student2), svc("ICT support"), "Portal login broken");
    const reg = await loginAs(w.registry);
    await status(reg, r1.id, "IN_PROGRESS");

    const all = await a.get("/api/admin/requests");
    expect(all.body.pagination.total).toBe(3);
    expect(new Set(all.body.data.map((r) => r.department.name))).toEqual(new Set(["Registry", "Finance", "ICT"]));
    expect((await a.get("/api/admin/requests?status=IN_PROGRESS")).body.data).toHaveLength(1);
    expect((await a.get(`/api/admin/requests?departmentId=${w.depts["Finance"].id}`)).body.data).toHaveLength(1);
    expect((await a.get(`/api/admin/requests?serviceId=${svc("ICT support")}`)).body.data).toHaveLength(1);
    expect((await a.get("/api/admin/requests?q=other student")).body.data).toHaveLength(1);
    expect((await a.get("/api/admin/requests?q=visa")).body.data).toHaveLength(1);
    expect((await a.get("/api/admin/requests?pageSize=2")).body.data).toHaveLength(2);

    const one = await a.get(`/api/admin/requests/${r1.id}`);
    expect(one.status).toBe(200);
    expect(one.body.data.history).toHaveLength(2);
    expect(one.body.data.actions).toMatchObject({ allowedStatuses: [], canComment: false });
    expect((await a.get("/api/admin/requests/999999")).status).toBe(404);
  });

  it("inspecting a request is recorded in the audit trail", async () => {
    const r = await submitRequest(s, svc("ICT support"));
    await a.get(`/api/admin/requests/${r.id}`);
    const log = await prisma.auditLog.findFirst({ where: { action: "REQUEST_VIEWED_BY_ADMIN" } });
    expect(log).toMatchObject({ actorId: w.admin.id, entityId: String(r.id) });
  });

  it("monitoring is NOT processing: an administrator cannot change status, comment, upload or use staff/student request routes", async () => {
    const r = await submitRequest(s, svc("ICT support"), "Need help");
    expect((await status(a, r.id, "IN_PROGRESS")).status).toBe(403);
    expect((await a.get("/api/staff/requests")).status).toBe(403);
    expect((await a.post(`/api/requests/${r.id}/comments`, { body: "admin comment" })).status).toBe(403);
    expect((await a.get(`/api/requests/${r.id}`)).status).toBe(403);
    expect((await a.get("/api/requests/my")).status).toBe(403);
    expect((await a.upload(`/api/requests/${r.id}/documents`, {}, PDF)).status).toBe(403);
    expect((await prisma.serviceRequest.findUnique({ where: { id: r.id } })).status).toBe("SUBMITTED");
  });

  it("staff cannot use the admin monitoring routes", async () => {
    const reg = await loginAs(w.registry);
    expect((await reg.get("/api/admin/requests")).status).toBe(403);
    expect((await reg.get("/api/admin/requests/1")).status).toBe(403);
  });
});

describe("reopening final requests (administrator only)", () => {
  let req, reg;
  beforeEach(async () => {
    reg = await loginAs(w.registry);
    req = await submitRequest(s, svc("Transcript request"));
    await status(reg, req.id, "IN_PROGRESS"); await status(reg, req.id, "REJECTED", "Missing documents.");
    memoryMailer.reset();
  });
  const reopen = (c, reason = "Student supplied the missing documents.") => c.post(`/api/admin/requests/${req.id}/reopen`, { reason });

  it("requires a meaningful explanation", async () => {
    expect((await reopen(a, "")).status).toBe(400);
    expect((await reopen(a, "short")).status).toBe(400);
    expect((await prisma.serviceRequest.findUnique({ where: { id: req.id } })).status).toBe("REJECTED");
  });

  it("reopens to IN_PROGRESS, recording history, an audit entry and notifying the student", async () => {
    const res = await reopen(a);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("IN_PROGRESS");
    const last = res.body.data.history.at(-1);
    expect(last).toMatchObject({ fromStatus: "REJECTED", toStatus: "IN_PROGRESS", changedBy: { name: "Admin User" } });
    expect(last.note).toContain("Student supplied the missing documents.");
    const log = await prisma.auditLog.findFirst({ where: { action: "REQUEST_REOPENED" } });
    expect(log.metadata).toMatchObject({ from: "REJECTED", to: "IN_PROGRESS", reason: "Student supplied the missing documents." });
    await notifications.idle();
    expect(memoryMailer.outbox[0].subject).toContain("Reopened");
    // work can continue normally afterwards
    expect((await status(reg, req.id, "APPROVED", "Now fine")).status).toBe(200);
  });

  it("only final requests can be reopened", async () => {
    await reopen(a);
    const again = await reopen(a);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("NOT_REOPENABLE");
  });

  it("staff and students cannot reopen", async () => {
    expect((await reopen(reg)).status).toBe(403);
    expect((await reopen(s)).status).toBe(403);
    expect((await status(reg, req.id, "IN_PROGRESS")).status).toBe(409); // staff still cannot bypass the lifecycle
  });
});

describe("user management", () => {
  const roleOf = async (id) => (await prisma.user.findUnique({ where: { id } })).role;

  it("lists users with search, role filter and pagination, never exposing password hashes", async () => {
    const res = await a.get("/api/admin/users?pageSize=3");
    expect(res.body.pagination.total).toBe(6);
    expect(res.body.data).toHaveLength(3);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/);
    expect((await a.get("/api/admin/users?role=STAFF")).body.data).toHaveLength(3);
    expect((await a.get("/api/admin/users?q=registry")).body.data).toHaveLength(1);
  });

  it("promotes a verified student to STAFF with a department, audits it, and the new role works immediately", async () => {
    const res = await a.patch(`/api/admin/users/${w.student2.id}/role`, { role: "STAFF", departmentId: w.depts["Finance"].id });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ role: "STAFF", department: { name: "Finance" } });
    const log = await prisma.auditLog.findFirst({ where: { action: "USER_ROLE_CHANGED" } });
    expect(log.metadata).toMatchObject({ from: "STUDENT", to: "STAFF", toDepartment: "Finance" });
    expect((await (await loginAs(w.student2)).get("/api/staff/requests")).status).toBe(200);
  });

  it("requires a department for STAFF, an active department, and a verified email", async () => {
    const id = w.student2.id;
    expect((await a.patch(`/api/admin/users/${id}/role`, { role: "STAFF" })).body.error.code).toBe("DEPARTMENT_REQUIRED");
    await prisma.department.update({ where: { id: w.depts["ICT"].id }, data: { isActive: false } });
    expect((await a.patch(`/api/admin/users/${id}/role`, { role: "STAFF", departmentId: w.depts["ICT"].id })).body.error.code).toBe("INVALID_DEPARTMENT");
    const unverified = await createUser({ verified: false });
    const res = await a.patch(`/api/admin/users/${unverified.id}/role`, { role: "STAFF", departmentId: w.depts["Finance"].id });
    expect(res.body.error.code).toBe("EMAIL_NOT_VERIFIED");
    expect(await roleOf(id)).toBe("STUDENT");
  });

  it("clears the department when a staff member becomes a student or admin", async () => {
    const res = await a.patch(`/api/admin/users/${w.registry.id}/role`, { role: "STUDENT" });
    expect(res.body.data).toMatchObject({ role: "STUDENT", departmentId: null });
  });

  it("an administrator cannot change their own role, department or status", async () => {
    for (const [path, body] of [["role", { role: "STUDENT" }], ["status", { isActive: false }]]) {
      const res = await a.patch(`/api/admin/users/${w.admin.id}/${path}`, body);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("CANNOT_MODIFY_SELF");
    }
    expect(await roleOf(w.admin.id)).toBe("ADMIN");
  });

  it("the system always keeps one active administrator (guard tested at service level)", async () => {
    const other = { id: "00000000-0000-0000-0000-000000000000", role: "ADMIN" }; // acting admin that is not the target
    await expect(adminUsers.changeRole(config, other, w.admin.id, { role: "STUDENT" }, {})).rejects.toMatchObject({ code: "LAST_ADMIN" });
    await expect(adminUsers.setActive(other, w.admin.id, false, {})).rejects.toMatchObject({ code: "LAST_ADMIN" });
    // with a second admin the demotion is allowed
    const second = await createUser({ role: "ADMIN" });
    const res = await a.patch(`/api/admin/users/${second.id}/role`, { role: "STUDENT" });
    expect(res.status).toBe(200);
  });

  it("assigns a staff member to another department; refuses non-staff", async () => {
    const res = await a.patch(`/api/admin/users/${w.registry.id}/department`, { departmentId: w.depts["Finance"].id });
    expect(res.body.data.department.name).toBe("Finance");
    expect((await a.patch(`/api/admin/users/${w.student.id}/department`, { departmentId: w.depts["Finance"].id })).body.error.code).toBe("NOT_STAFF");
    expect((await a.patch(`/api/admin/users/${w.registry.id}/department`, { departmentId: 9999 })).status).toBe(400);
    expect(await prisma.auditLog.count({ where: { action: "USER_DEPARTMENT_CHANGED" } })).toBe(1);
  });

  it("deactivating a user logs them out everywhere and blocks login", async () => {
    const victim = await loginAs(w.student);
    expect((await a.patch(`/api/admin/users/${w.student.id}/status`, { isActive: false })).status).toBe(200);
    expect((await victim.get("/api/auth/me")).status).toBe(401);
    expect(await prisma.session.count({ where: { userId: w.student.id } })).toBe(0);
    const supertest = (await import("supertest")).default; const { defaultApp, PASSWORD } = await import("./helpers.js");
    const login = await supertest(defaultApp()).post("/api/auth/login").send({ email: w.student.email, password: PASSWORD });
    expect(login.body.error.code).toBe("ACCOUNT_DISABLED");
  });

  it("returns 404 for unknown users and 400 for malformed ids and bodies", async () => {
    expect((await a.patch("/api/admin/users/00000000-0000-4000-8000-000000000000/role", { role: "STUDENT" })).status).toBe(404);
    expect((await a.patch("/api/admin/users/not-a-uuid/role", { role: "STUDENT" })).status).toBe(400);
    expect((await a.patch(`/api/admin/users/${w.student.id}/role`, { role: "SUPERUSER" })).status).toBe(400);
  });
});

describe("departments and services", () => {
  it("creates and renames departments; names are unique", async () => {
    const c = await a.post("/api/admin/departments", { name: "Library" });
    expect(c.status).toBe(201);
    expect((await a.post("/api/admin/departments", { name: "Library" })).body.error.code).toBe("NAME_TAKEN");
    expect((await a.patch(`/api/admin/departments/${c.body.data.id}`, { name: "Main Library" })).body.data.name).toBe("Main Library");
    const list = await a.get("/api/admin/departments");
    expect(list.body.data.find((d) => d.name === "Registry")).toMatchObject({ staffCount: 1, serviceCount: 2 });
    expect(await prisma.auditLog.count({ where: { action: { in: ["DEPARTMENT_CREATED", "DEPARTMENT_UPDATED"] } } })).toBe(2);
  });

  it("will not deactivate a department that still has active services or staff", async () => {
    const res = await a.patch(`/api/admin/departments/${w.depts["Registry"].id}`, { isActive: false });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("DEPARTMENT_IN_USE");
    const empty = await a.post("/api/admin/departments", { name: "Temp" });
    expect((await a.patch(`/api/admin/departments/${empty.body.data.id}`, { isActive: false })).body.data.isActive).toBe(false);
  });

  it("creates services (routed to an active department) and updates them; routing changes are audited", async () => {
    const c = await a.post("/api/admin/services", { name: "ID card replacement", description: "Lost ID card", departmentId: w.depts["Student Affairs"].id });
    expect(c.status).toBe(201);
    expect(c.body.data.department.name).toBe("Student Affairs");
    expect((await a.post("/api/admin/services", { name: "ID card replacement", departmentId: w.depts["ICT"].id })).body.error.code).toBe("NAME_TAKEN");
    expect((await a.post("/api/admin/services", { name: "Bad", departmentId: 9999 })).body.error.code).toBe("INVALID_DEPARTMENT");

    const upd = await a.patch(`/api/admin/services/${c.body.data.id}`, { departmentId: w.depts["Registry"].id });
    expect(upd.body.data.department.name).toBe("Registry");
    const routing = await prisma.auditLog.findFirst({ where: { action: "SERVICE_ROUTING_CHANGED" } });
    expect(routing.metadata).toMatchObject({ service: "ID card replacement", from: "Student Affairs", to: "Registry" });
    expect((await a.patch(`/api/admin/services/${c.body.data.id}`, {})).status).toBe(400);
    expect((await a.get("/api/admin/services")).body.data).toHaveLength(6);
  });
});

describe("audit logs", () => {
  it("lists audit entries with filters and pagination", async () => {
    await submitRequest(s, svc("ICT support"));
    await a.patch(`/api/admin/users/${w.student2.id}/status`, { isActive: false });
    const all = await a.get("/api/admin/audit-logs");
    const actions = all.body.data.map((x) => x.action);
    expect(actions).toEqual(expect.arrayContaining(["AUTH_LOGIN_SUCCESS", "REQUEST_SUBMITTED", "USER_STATUS_CHANGED"]));
    expect(all.body.data[0].actor).toMatchObject({ name: expect.any(String) });
    expect((await a.get("/api/admin/audit-logs?action=REQUEST_SUBMITTED")).body.data).toHaveLength(1);
    expect((await a.get(`/api/admin/audit-logs?actorId=${w.student.id}&action=REQUEST_SUBMITTED`)).body.data).toHaveLength(1);
    expect((await a.get("/api/admin/audit-logs?pageSize=2")).body.data).toHaveLength(2);
    expect((await a.get("/api/admin/audit-logs?from=2999-01-01")).body.data).toHaveLength(0);
  });

  it("records failed logins without the password", async () => {
    const supertest = (await import("supertest")).default; const { defaultApp } = await import("./helpers.js");
    await supertest(defaultApp()).post("/api/auth/login").send({ email: w.student.email, password: "Wrong-Passw0rd-xyz" });
    const log = await prisma.auditLog.findFirst({ where: { action: "AUTH_LOGIN_FAILED" } });
    expect(log).toBeTruthy();
    expect(JSON.stringify(log)).not.toContain("Wrong-Passw0rd-xyz");
  });

  it("offers NO way to modify or delete audit records through the API", async () => {
    await submitRequest(s, svc("ICT support"));
    const first = await prisma.auditLog.findFirst();
    for (const method of ["post", "put", "patch", "delete"]) {
      for (const url of ["/api/admin/audit-logs", `/api/admin/audit-logs/${first.id}`]) {
        const res = await a[method](url, {});
        expect([404, 405], `${method} ${url}`).toContain(res.status);
      }
    }
    expect(await prisma.auditLog.findUnique({ where: { id: first.id } })).toMatchObject({ action: first.action });
  });

  it("is restricted to administrators", async () => {
    for (const c of [await loginAs(w.registry), s]) expect((await c.get("/api/admin/audit-logs")).status).toBe(403);
  });
});
