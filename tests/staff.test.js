import { describe, it, expect, beforeEach } from "vitest";
import { world, loginAs, submitRequest, createUser, prisma, memoryMailer, notifications } from "./helpers.js";

let w, s, registry, finance, req;
const setStatus = (c, id, status, note) => c.patch(`/api/staff/requests/${id}/status`, { status, note });
beforeEach(async () => {
  w = await world();
  s = await loginAs(w.student); registry = await loginAs(w.registry); finance = await loginAs(w.finance);
  req = await submitRequest(s, w.services["Transcript request"].id, "I need an official transcript.");
});

describe("department queue", () => {
  it("shows only the staff member's own department, with search and status filter", async () => {
    await submitRequest(s, w.services["Fee clearance"].id, "Finance related request");
    await submitRequest(s, w.services["Enrolment letter"].id, "Letter for my visa");
    const q = await registry.get("/api/staff/requests");
    expect(q.status).toBe(200);
    expect(q.body.pagination.total).toBe(2);
    expect(q.body.data.every((r) => r.department.name === "Registry")).toBe(true);
    expect((await registry.get("/api/staff/requests?q=visa")).body.data).toHaveLength(1);
    expect((await registry.get(`/api/staff/requests?q=${req.reference}`)).body.data).toHaveLength(1);
    expect((await registry.get(`/api/staff/requests?q=${req.id}`)).body.data[0].id).toBe(req.id);
    expect((await registry.get("/api/staff/requests?status=IN_PROGRESS")).body.data).toHaveLength(0);
    expect((await finance.get("/api/staff/requests")).body.data).toHaveLength(1);
    expect((await (await loginAs(w.ict)).get("/api/staff/requests")).body.data).toHaveLength(0);
  });

  it("staff of another department cannot open, comment on, or change a request (404)", async () => {
    expect((await finance.get(`/api/requests/${req.id}`)).status).toBe(404);
    expect((await finance.post(`/api/requests/${req.id}/comments`, { body: "sneaky" })).status).toBe(404);
    expect((await setStatus(finance, req.id, "IN_PROGRESS")).status).toBe(404);
    expect((await prisma.serviceRequest.findUnique({ where: { id: req.id } })).status).toBe("SUBMITTED");
  });

  it("staff can open a department request and see the student's details and allowed next statuses", async () => {
    const r = await registry.get(`/api/requests/${req.id}`);
    expect(r.status).toBe(200);
    expect(r.body.data.student).toMatchObject({ name: "Fatou Student", email: w.student.email });
    expect(r.body.data.actions.allowedStatuses).toEqual(["IN_PROGRESS"]);
  });
});

describe("the controlled request lifecycle", () => {
  it("walks the legal path SUBMITTED -> IN_PROGRESS -> MORE_INFO_NEEDED -> IN_PROGRESS -> APPROVED", async () => {
    const steps = [["IN_PROGRESS"], ["MORE_INFO_NEEDED", "Please upload your student ID."], ["IN_PROGRESS"], ["APPROVED", "Ready for collection."]];
    for (const [status, note] of steps) {
      const res = await setStatus(registry, req.id, status, note);
      expect(res.status, status).toBe(200);
      expect(res.body.data.status).toBe(status);
    }
    const detail = (await s.get(`/api/requests/${req.id}`)).body.data;
    expect(detail.history.map((h) => h.toStatus)).toEqual(["SUBMITTED", "IN_PROGRESS", "MORE_INFO_NEEDED", "IN_PROGRESS", "APPROVED"]);
    expect(detail.history[2]).toMatchObject({ fromStatus: "IN_PROGRESS", note: "Please upload your student ID.", changedBy: { name: "Registry Staff" } });
    expect(detail.assignedStaff.name).toBe("Registry Staff");
    const audits = await prisma.auditLog.findMany({ where: { action: "REQUEST_STATUS_CHANGED" }, orderBy: { id: "asc" } });
    expect(audits.map((a) => a.metadata.to)).toEqual(["IN_PROGRESS", "MORE_INFO_NEEDED", "IN_PROGRESS", "APPROVED"]);
  });

  it("allows REJECTED from IN_PROGRESS (with an explanation)", async () => {
    await setStatus(registry, req.id, "IN_PROGRESS");
    const res = await setStatus(registry, req.id, "REJECTED", "Outstanding fees.");
    expect(res.body.data.status).toBe("REJECTED");
  });

  it.each([
    ["SUBMITTED", "APPROVED"], ["SUBMITTED", "REJECTED"], ["SUBMITTED", "MORE_INFO_NEEDED"], ["SUBMITTED", "SUBMITTED"],
  ])("refuses %s -> %s", async (from, to) => {
    const res = await setStatus(registry, req.id, to, "because");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("INVALID_TRANSITION");
    expect(res.body.error.details.allowed).toEqual(["IN_PROGRESS"]);
  });

  it("refuses MORE_INFO_NEEDED -> APPROVED/REJECTED and any move out of a FINAL status", async () => {
    await setStatus(registry, req.id, "IN_PROGRESS");
    await setStatus(registry, req.id, "MORE_INFO_NEEDED", "Need ID");
    expect((await setStatus(registry, req.id, "APPROVED", "x")).status).toBe(409);
    expect((await setStatus(registry, req.id, "REJECTED", "x")).status).toBe(409);
    await setStatus(registry, req.id, "IN_PROGRESS");
    await setStatus(registry, req.id, "APPROVED", "Done");
    for (const to of ["SUBMITTED", "IN_PROGRESS", "MORE_INFO_NEEDED", "REJECTED", "APPROVED"]) {
      expect((await setStatus(registry, req.id, to, "again")).status, to).toBe(409);
    }
    expect((await registry.get(`/api/requests/${req.id}`)).body.data.actions.allowedStatuses).toEqual([]);
  });

  it("requires an explanation for MORE_INFO_NEEDED and REJECTED", async () => {
    await setStatus(registry, req.id, "IN_PROGRESS");
    for (const to of ["MORE_INFO_NEEDED", "REJECTED"]) {
      const res = await setStatus(registry, req.id, to, "   ");
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("NOTE_REQUIRED");
    }
    expect((await prisma.serviceRequest.findUnique({ where: { id: req.id } })).status).toBe("IN_PROGRESS");
  });

  it("rejects values that are not statuses", async () => {
    expect((await setStatus(registry, req.id, "DONE")).status).toBe(400);
    expect((await registry.patch(`/api/staff/requests/${req.id}/status`, {})).status).toBe(400);
  });

  it("two simultaneous decisions cannot both win", async () => {
    await setStatus(registry, req.id, "IN_PROGRESS");
    const second = await loginAs(await createUser({ role: "STAFF", name: "Registry Two", departmentId: w.depts["Registry"].id }));
    const [a, b] = await Promise.all([setStatus(registry, req.id, "APPROVED", "ok"), setStatus(second, req.id, "REJECTED", "no")]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await prisma.requestHistory.count({ where: { requestId: req.id } })).toBe(3); // submitted, in progress, ONE decision
  });

  it("staff cannot process their own request", async () => {
    const staffRequester = await createUser({ role: "STAFF", name: "Self Servicer", departmentId: w.depts["Registry"].id });
    const c = await loginAs(staffRequester);
    // make a request owned by this staff member directly in the DB
    const own = await prisma.serviceRequest.create({ data: { studentId: staffRequester.id, serviceId: w.services["Transcript request"].id, departmentId: w.depts["Registry"].id, details: "my own request" } });
    const res = await setStatus(c, own.id, "IN_PROGRESS");
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CONFLICT_OF_INTEREST");
  });

  it("students cannot change status; they get 403", async () => {
    expect((await setStatus(s, req.id, "IN_PROGRESS")).status).toBe(403);
  });
});

describe("notifications on status changes", () => {
  it("emails the student with name, reference, service, status and the explanation", async () => {
    await setStatus(registry, req.id, "IN_PROGRESS");
    await setStatus(registry, req.id, "MORE_INFO_NEEDED", "Please upload a copy of your ID.");
    await setStatus(registry, req.id, "IN_PROGRESS");
    await setStatus(registry, req.id, "REJECTED", "Fees outstanding.");
    await notifications.idle();
    const sent = memoryMailer.outbox.filter((m) => m.to === w.student.email);
    expect(sent).toHaveLength(5); // submission + 4 changes
    const info = sent.find((m) => m.subject.includes("More Info Needed"));
    expect(info.text).toContain("Fatou Student");
    expect(info.text).toContain(req.reference);
    expect(info.text).toContain("Transcript request");
    expect(info.text).toContain("Please upload a copy of your ID.");
    expect(sent.at(-1).subject).toContain("Rejected");
  });
});

describe("staff comments", () => {
  it("staff can comment in their department, the student sees it; student can reply while open but not after closing", async () => {
    await setStatus(registry, req.id, "IN_PROGRESS");
    const c = await registry.post(`/api/requests/${req.id}/comments`, { body: "We are checking your records." });
    expect(c.status).toBe(201);
    expect(c.body.data.author.role).toBe("STAFF");
    expect((await s.get(`/api/requests/${req.id}`)).body.data.comments[0].body).toBe("We are checking your records.");
    expect((await s.post(`/api/requests/${req.id}/comments`, { body: "Thank you" })).status).toBe(201);
    await setStatus(registry, req.id, "APPROVED", "Done");
    const closed = await s.post(`/api/requests/${req.id}/comments`, { body: "One more thing" });
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe("REQUEST_CLOSED");
    expect((await registry.post(`/api/requests/${req.id}/comments`, { body: "Collect on Monday." })).status).toBe(201);
  });
});
