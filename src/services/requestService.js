import { prisma } from "../config/db.js";
import { AppError, badRequest, conflict, forbidden, notFound } from "../utils/AppError.js";
import { pageArgs, pageMeta } from "../utils/pagination.js";
import { assertTransition, isFinal, NOTE_REQUIRED, REOPEN_TARGET } from "../config/lifecycle.js";
import { requestScope } from "./requestAccess.js";
import { requestListDto, requestDetailDto, requestDetailInclude } from "./serializers.js";
import { stageUpload, discardUpload, documentRow } from "./documentService.js";
import * as audit from "./auditService.js";
import * as notifications from "./notificationService.js";

const listInclude = {
  service: { select: { id: true, name: true } },
  department: { select: { id: true, name: true } },
  student: { select: { id: true, name: true } },
  _count: { select: { documents: true, comments: true } },
};

function searchWhere(q) {
  if (!q) return {};
  const or = [
    { details: { contains: q, mode: "insensitive" } },
    { service: { name: { contains: q, mode: "insensitive" } } },
    { student: { name: { contains: q, mode: "insensitive" } } },
  ];
  const m = q.match(/^(?:ssr-)?0*(\d{1,9})$/i); // "12", "SSR-000012"
  if (m) or.push({ id: Number(m[1]) });
  return { OR: or };
}

// Shared by the student list, the staff queue and the admin "All requests" tab.
export async function listRequests(baseWhere, query) {
  const where = { ...baseWhere, ...(query.status ? { status: query.status } : {}), ...searchWhere(query.q) };
  const [total, rows] = await Promise.all([
    prisma.serviceRequest.count({ where }),
    prisma.serviceRequest.findMany({ where, include: listInclude, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...pageArgs(query) }),
  ]);
  return { data: rows.map(requestListDto), pagination: pageMeta(query, total) };
}

export const listMine = (student, query) => listRequests({ studentId: student.id }, query);
export const listForStaff = (staff, query) => listRequests(requestScope(staff), query);

export async function getRequest(user, id) {
  const r = await prisma.serviceRequest.findFirst({ where: { id, ...requestScope(user) }, include: requestDetailInclude });
  if (!r) throw notFound("Request not found.");
  return requestDetailDto(r, user);
}

// ---------- CREATE (department routing happens HERE, on the server) ----------
export async function createRequest(cfg, student, { serviceId, details }, file, ctx) {
  const staged = file ? await stageUpload(cfg, file) : null; // validate the file BEFORE touching the database
  let requestId;
  try {
    // One transaction: the request, its first history entry, the document row and the audit entry
    // either ALL exist or NONE do. If any step fails, PostgreSQL rolls everything back.
    requestId = await prisma.$transaction(async (tx) => {
      const service = await tx.service.findUnique({ where: { id: serviceId }, include: { department: true } });
      if (!service || !service.isActive || !service.department.isActive) throw badRequest("That service is not currently available.", "SERVICE_UNAVAILABLE");
      const request = await tx.serviceRequest.create({
        // departmentId is copied from the service NOW. Later routing changes never move this request.
        data: { studentId: student.id, serviceId: service.id, departmentId: service.departmentId, details, status: "SUBMITTED" },
      });
      await tx.requestHistory.create({ data: { requestId: request.id, fromStatus: null, toStatus: "SUBMITTED", changedById: student.id } });
      if (staged) await tx.document.create({ data: documentRow(staged, request.id, student.id) });
      await audit.record(tx, {
        actorId: student.id, action: audit.AUDIT.REQUEST_SUBMITTED, entityType: "ServiceRequest", entityId: request.id, ip: ctx.ip,
        metadata: { serviceId: service.id, serviceName: service.name, departmentId: service.departmentId, departmentName: service.department.name, hasDocument: !!staged },
      });
      return request.id;
    });
  } catch (err) {
    await discardUpload(cfg, staged);
    throw err;
  }
  const full = await prisma.serviceRequest.findUnique({ where: { id: requestId }, include: requestDetailInclude });
  notifications.sendRequestUpdate(cfg, { request: full, status: "SUBMITTED" });
  return requestDetailDto(full, student);
}

// ---------- COMMENTS ----------
export async function addComment(user, id, body) {
  const request = await prisma.serviceRequest.findFirst({ where: { id, ...requestScope(user) }, select: { id: true, status: true } });
  if (!request) throw notFound("Request not found.");
  if (user.role === "STUDENT" && isFinal(request.status)) throw conflict("This request is closed, so you can no longer add comments.", "REQUEST_CLOSED");
  const c = await prisma.comment.create({ data: { requestId: id, authorId: user.id, body }, include: { author: { select: { id: true, name: true, role: true } } } });
  return { id: c.id, body: c.body, createdAt: c.createdAt, author: c.author };
}

// ---------- STATUS CHANGES (one shared, transactional core) ----------
async function applyTransition(tx, { request, to, actor, note, auditAction, auditMeta, ip }) {
  // "Compare and swap": the UPDATE only succeeds if the status is STILL what we read a moment ago.
  // If two people act at the same time, the second one gets a 409 instead of silently overwriting.
  const updated = await tx.serviceRequest.updateMany({
    where: { id: request.id, status: request.status },
    data: { status: to, ...(to === "IN_PROGRESS" && !request.assignedStaffId && actor.role === "STAFF" ? { assignedStaffId: actor.id } : {}) },
  });
  if (updated.count !== 1) throw conflict("Someone else just changed this request. Refresh and try again.", "STALE_STATUS");
  await tx.requestHistory.create({ data: { requestId: request.id, fromStatus: request.status, toStatus: to, changedById: actor.id, note: note ?? null } });
  await audit.record(tx, { actorId: actor.id, action: auditAction, entityType: "ServiceRequest", entityId: request.id, ip, metadata: { from: request.status, to, note: note ?? null, ...auditMeta } });
}

export async function changeStatus(cfg, staff, id, { status, note }, ctx) {
  await prisma.$transaction(async (tx) => {
    const request = await tx.serviceRequest.findFirst({ where: { id, ...requestScope(staff) } });
    if (!request) throw notFound("Request not found.");
    if (request.studentId === staff.id) throw forbidden("You cannot process your own request.", "CONFLICT_OF_INTEREST");
    assertTransition(request.status, status);
    if (NOTE_REQUIRED.includes(status) && !note) throw badRequest("Please explain this decision. The student will receive your explanation.", "NOTE_REQUIRED");
    await applyTransition(tx, { request, to: status, actor: staff, note, auditAction: audit.AUDIT.REQUEST_STATUS_CHANGED, ip: ctx.ip });
  });
  return afterChange(cfg, staff, id, { status, note });
}

export async function reopenRequest(cfg, admin, id, reason, ctx) {
  await prisma.$transaction(async (tx) => {
    const request = await tx.serviceRequest.findUnique({ where: { id } });
    if (!request) throw notFound("Request not found.");
    if (!isFinal(request.status)) throw new AppError(409, "NOT_REOPENABLE", "Only approved or rejected requests can be reopened.");
    await applyTransition(tx, { request, to: REOPEN_TARGET, actor: admin, note: `Reopened by administrator: ${reason}`, auditAction: audit.AUDIT.REQUEST_REOPENED, auditMeta: { reason }, ip: ctx.ip });
  });
  return afterChange(cfg, admin, id, { status: REOPEN_TARGET, note: reason, reopened: true });
}

async function afterChange(cfg, viewer, id, { status, note, reopened = false }) {
  const full = await prisma.serviceRequest.findUnique({ where: { id }, include: requestDetailInclude });
  notifications.sendRequestUpdate(cfg, { request: full, status, note, reopened });
  return requestDetailDto(full, viewer);
}

// ---------- ADMIN MONITORING (read-only) ----------
export async function adminList(query) {
  const base = { ...(query.departmentId ? { departmentId: query.departmentId } : {}), ...(query.serviceId ? { serviceId: query.serviceId } : {}) };
  return listRequests(base, query);
}

export async function adminGet(admin, id, ctx) {
  const r = await prisma.serviceRequest.findUnique({ where: { id }, include: requestDetailInclude });
  if (!r) throw notFound("Request not found.");
  // Looking at a student's private request is itself recorded, so administrators are accountable too.
  await audit.record(prisma, { actorId: admin.id, action: audit.AUDIT.REQUEST_VIEWED_BY_ADMIN, entityType: "ServiceRequest", entityId: id, ip: ctx.ip });
  return requestDetailDto(r, admin);
}
