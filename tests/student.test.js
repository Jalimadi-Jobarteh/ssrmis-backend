import { describe, it, expect, beforeEach } from "vitest";
import { world, loginAs, submitRequest, prisma, memoryMailer, notifications } from "./helpers.js";

let w, s, s2;
beforeEach(async () => { w = await world(); s = await loginAs(w.student); s2 = await loginAs(w.student2); });

describe("submitting a request", () => {
  it("routes to the service's department on the SERVER, stores everything, and returns the new record", async () => {
    const res = await s.post("/api/requests", { serviceId: w.services["Fee clearance"].id, details: "Please clear my fees for semester one." });
    expect(res.status).toBe(201);
    const r = res.body.data;
    expect(r).toMatchObject({ status: "SUBMITTED", service: { name: "Fee clearance" }, department: { name: "Finance" }, student: { id: w.student.id } });
    expect(r.reference).toMatch(/^SSR-\d{6}$/);
    expect(r.history).toHaveLength(1);
    expect(r.history[0]).toMatchObject({ fromStatus: null, toStatus: "SUBMITTED", changedBy: { id: w.student.id } });

    const row = await prisma.serviceRequest.findUnique({ where: { id: r.id } });
    expect(row.departmentId).toBe(w.depts["Finance"].id);
    const audit = await prisma.auditLog.findFirst({ where: { action: "REQUEST_SUBMITTED" } });
    expect(audit).toMatchObject({ actorId: w.student.id, entityId: String(r.id) });
    expect(audit.metadata.departmentName).toBe("Finance");
  });

  it("ignores any department the client tries to choose", async () => {
    const res = await s.post("/api/requests", { serviceId: w.services["Fee clearance"].id, details: "Some details here.", departmentId: w.depts["ICT"].id, studentId: w.student2.id, status: "APPROVED" });
    expect(res.status).toBe(201);
    expect(res.body.data.department.name).toBe("Finance");
    expect(res.body.data.status).toBe("SUBMITTED");
    expect(res.body.data.student.id).toBe(w.student.id);
  });

  it("emails the student a confirmation (only after the data is saved)", async () => {
    await submitRequest(s, w.services["ICT support"].id);
    await notifications.idle();
    expect(memoryMailer.outbox).toHaveLength(1);
    const m = memoryMailer.outbox[0];
    expect(m.to).toBe(w.student.email);
    expect(m.text).toMatch(/Fatou Student/);
    expect(m.text).toMatch(/SSR-\d{6}/);
    expect(m.text).toMatch(/ICT support/);
    expect(m.text).toMatch(/Submitted/);
  });

  it("escapes HTML in names inside emails", async () => {
    await prisma.user.update({ where: { id: w.student.id }, data: { name: "<script>alert(1)</script>" } });
    await submitRequest(s, w.services["ICT support"].id);
    await notifications.idle();
    expect(memoryMailer.outbox[0].html).not.toContain("<script>");
  });

  it.each([
    ["missing service", { details: "Valid details here" }],
    ["non-numeric service", { serviceId: "abc", details: "Valid details here" }],
    ["too-short details", { serviceId: 1, details: "hi" }],
    ["too-long details", { serviceId: 1, details: "x".repeat(2001) }],
  ])("rejects %s with 400", async (_n, body) => {
    const res = await s.post("/api/requests", body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects unknown and deactivated services", async () => {
    expect((await s.post("/api/requests", { serviceId: 9999, details: "Valid details here" })).body.error.code).toBe("SERVICE_UNAVAILABLE");
    await prisma.service.update({ where: { id: w.services["ICT support"].id }, data: { isActive: false } });
    expect((await s.post("/api/requests", { serviceId: w.services["ICT support"].id, details: "Valid details here" })).status).toBe(400);
    const list = await s.get("/api/services");
    expect(list.body.data.map((x) => x.name)).not.toContain("ICT support");
    expect(list.body.data).toHaveLength(4);
  });

  it("staff and admins cannot submit requests", async () => {
    for (const u of [w.registry, w.admin]) {
      const c = await loginAs(u);
      expect((await c.post("/api/requests", { serviceId: 1, details: "Valid details here" })).status).toBe(403);
    }
  });
});

describe("viewing requests", () => {
  it("lists only my own requests, newest first, with pagination, search and status filter", async () => {
    for (let i = 1; i <= 5; i++) await submitRequest(s, w.services["Transcript request"].id, `Transcript number ${i} for me`);
    await submitRequest(s, w.services["ICT support"].id, "Wifi is down in the hostel");
    await submitRequest(s2, w.services["ICT support"].id, "Belongs to somebody else");

    const all = await s.get("/api/requests/my?pageSize=4");
    expect(all.body.pagination).toEqual({ page: 1, pageSize: 4, total: 6, totalPages: 2 });
    expect(all.body.data).toHaveLength(4);
    expect(all.body.data[0].details).toBe("Wifi is down in the hostel");
    expect(all.body.data.every((r) => r.student.id === w.student.id)).toBe(true);
    expect((await s.get("/api/requests/my?pageSize=4&page=2")).body.data).toHaveLength(2);
    expect((await s.get("/api/requests/my?q=wifi")).body.data).toHaveLength(1);
    expect((await s.get("/api/requests/my?q=transcript")).body.data).toHaveLength(5);
    expect((await s.get("/api/requests/my?status=APPROVED")).body.data).toHaveLength(0);
    expect((await s.get("/api/requests/my?pageSize=500")).status).toBe(400);
  });

  it("can open my own request with history, comments and allowed actions", async () => {
    const r = await submitRequest(s, w.services["ICT support"].id);
    const res = await s.get(`/api/requests/${r.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.actions).toMatchObject({ canComment: true, canUploadDocument: true, allowedStatuses: [], canReopen: false });
  });

  it("gets 404 (not 403) for another student's request, and cannot comment or upload on it", async () => {
    const r = await submitRequest(s2, w.services["ICT support"].id);
    expect((await s.get(`/api/requests/${r.id}`)).status).toBe(404);
    expect((await s.post(`/api/requests/${r.id}/comments`, { body: "hello" })).status).toBe(404);
    expect((await s.upload(`/api/requests/${r.id}/documents`, {}, { buffer: Buffer.from("%PDF-1.4\n%%EOF"), filename: "a.pdf", contentType: "application/pdf" })).status).toBe(404);
  });

  it("handles malformed ids safely", async () => {
    expect((await s.get("/api/requests/abc")).status).toBe(400);
    expect((await s.get("/api/requests/99999999999999")).status).toBe(400);
    expect((await s.get("/api/requests/424242")).status).toBe(404);
  });

  it("students cannot reach staff or admin endpoints", async () => {
    for (const url of ["/api/staff/requests", "/api/admin/dashboard", "/api/admin/users", "/api/admin/audit-logs", "/api/admin/requests", "/api/admin/departments", "/api/admin/services"]) {
      expect((await s.get(url)).status, url).toBe(403);
    }
    const r = await submitRequest(s, w.services["ICT support"].id);
    expect((await s.patch(`/api/staff/requests/${r.id}/status`, { status: "APPROVED" })).status).toBe(403);
    expect((await s.patch(`/api/admin/users/${w.student.id}/role`, { role: "ADMIN" })).status).toBe(403);
    expect((await s.post(`/api/admin/requests/${r.id}/reopen`, { reason: "I would like it reopened" })).status).toBe(403);
  });
});

describe("comments", () => {
  it("student can comment on an open request; it appears in the thread with the author", async () => {
    const r = await submitRequest(s, w.services["ICT support"].id);
    const c = await s.post(`/api/requests/${r.id}/comments`, { body: "  Any update please?  " });
    expect(c.status).toBe(201);
    expect(c.body.data).toMatchObject({ body: "Any update please?", author: { id: w.student.id, role: "STUDENT" } });
    expect((await s.get(`/api/requests/${r.id}`)).body.data.comments).toHaveLength(1);
  });
  it("rejects empty and oversized comments", async () => {
    const r = await submitRequest(s, w.services["ICT support"].id);
    expect((await s.post(`/api/requests/${r.id}/comments`, { body: "   " })).status).toBe(400);
    expect((await s.post(`/api/requests/${r.id}/comments`, { body: "x".repeat(1001) })).status).toBe(400);
  });
  it("stores comments as inert text (no HTML is interpreted by the API)", async () => {
    const r = await submitRequest(s, w.services["ICT support"].id);
    const c = await s.post(`/api/requests/${r.id}/comments`, { body: "<img src=x onerror=alert(1)>" });
    expect(c.body.data.body).toBe("<img src=x onerror=alert(1)>");
    expect(c.headers["content-type"]).toMatch(/application\/json/);
  });
});

describe("department routing is a snapshot", () => {
  it("changing a service's department affects only FUTURE requests", async () => {
    const admin = await loginAs(w.admin);
    const before = await submitRequest(s, w.services["Fee clearance"].id);
    expect(before.department.name).toBe("Finance");

    const change = await admin.patch(`/api/admin/services/${w.services["Fee clearance"].id}`, { departmentId: w.depts["Registry"].id });
    expect(change.status).toBe(200);

    const after = await submitRequest(s, w.services["Fee clearance"].id);
    expect(after.department.name).toBe("Registry");
    expect((await s.get(`/api/requests/${before.id}`)).body.data.department.name).toBe("Finance"); // unchanged

    // staff visibility follows the snapshot
    const finance = await loginAs(w.finance);
    const registry = await loginAs(w.registry);
    expect((await finance.get(`/api/requests/${before.id}`)).status).toBe(200);
    expect((await registry.get(`/api/requests/${before.id}`)).status).toBe(404);
    expect((await registry.get(`/api/requests/${after.id}`)).status).toBe(200);
  });
});
