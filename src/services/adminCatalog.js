import { prisma } from "../config/db.js";
import { badRequest, conflict, notFound } from "../utils/AppError.js";
import * as audit from "./auditService.js";

const nameTaken = (what) => (err) => {
  if (err?.code === "P2002") throw conflict(`A ${what} with that name already exists.`, "NAME_TAKEN");
  throw err;
};

// ---------- Departments ----------
export async function listDepartments() {
  const rows = await prisma.department.findMany({
    orderBy: { name: "asc" },
    include: { _count: { select: { users: true, services: true } } },
  });
  return rows.map((d) => ({ id: d.id, name: d.name, isActive: d.isActive, staffCount: d._count.users, serviceCount: d._count.services }));
}

export async function createDepartment(admin, { name }, ctx) {
  return prisma.$transaction(async (tx) => {
    const d = await tx.department.create({ data: { name } });
    await audit.record(tx, { actorId: admin.id, action: audit.AUDIT.DEPARTMENT_CREATED, entityType: "Department", entityId: d.id, ip: ctx.ip, metadata: { name } });
    return { id: d.id, name: d.name, isActive: d.isActive, staffCount: 0, serviceCount: 0 };
  }).catch(nameTaken("department"));
}

export async function updateDepartment(admin, id, changes, ctx) {
  return prisma.$transaction(async (tx) => {
    const before = await tx.department.findUnique({ where: { id } });
    if (!before) throw notFound("Department not found.");
    if (changes.isActive === false && before.isActive) {
      const [services, staff] = await Promise.all([
        tx.service.count({ where: { departmentId: id, isActive: true } }),
        tx.user.count({ where: { departmentId: id, role: "STAFF", isActive: true } }),
      ]);
      if (services || staff) throw conflict("This department still has active services or staff. Move them first.", "DEPARTMENT_IN_USE", { activeServices: services, activeStaff: staff });
    }
    const after = await tx.department.update({ where: { id }, data: changes });
    await audit.record(tx, { actorId: admin.id, action: audit.AUDIT.DEPARTMENT_UPDATED, entityType: "Department", entityId: id, ip: ctx.ip, metadata: { before: { name: before.name, isActive: before.isActive }, after: { name: after.name, isActive: after.isActive } } });
    return { id: after.id, name: after.name, isActive: after.isActive };
  }).catch(nameTaken("department"));
}

// ---------- Services (and their department routing) ----------
const serviceDto = (s) => ({ id: s.id, name: s.name, description: s.description, isActive: s.isActive, departmentId: s.departmentId, department: s.department });
const svcInclude = { department: { select: { id: true, name: true, isActive: true } } };

export async function listServices({ onlyActive = false } = {}) {
  const rows = await prisma.service.findMany({
    where: onlyActive ? { isActive: true, department: { isActive: true } } : {},
    include: svcInclude,
    orderBy: { id: "asc" },
  });
  return rows.map(serviceDto);
}

async function requireActiveDepartment(tx, id) {
  const d = await tx.department.findUnique({ where: { id } });
  if (!d || !d.isActive) throw badRequest("Choose an active department.", "INVALID_DEPARTMENT");
}

export async function createService(admin, data, ctx) {
  return prisma.$transaction(async (tx) => {
    await requireActiveDepartment(tx, data.departmentId);
    const s = await tx.service.create({ data, include: svcInclude });
    await audit.record(tx, { actorId: admin.id, action: audit.AUDIT.SERVICE_CREATED, entityType: "Service", entityId: s.id, ip: ctx.ip, metadata: { name: s.name, department: s.department.name } });
    return serviceDto(s);
  }).catch(nameTaken("service"));
}

export async function updateService(admin, id, changes, ctx) {
  return prisma.$transaction(async (tx) => {
    const before = await tx.service.findUnique({ where: { id }, include: svcInclude });
    if (!before) throw notFound("Service not found.");
    const targetDept = changes.departmentId ?? before.departmentId;
    if (changes.departmentId !== undefined || changes.isActive === true) await requireActiveDepartment(tx, targetDept);
    // This changes the routing of FUTURE requests only. Existing requests keep the department they were submitted to.
    const after = await tx.service.update({ where: { id }, data: changes, include: svcInclude });
    const snapshot = (s) => ({ name: s.name, description: s.description, isActive: s.isActive, department: s.department.name });
    await audit.record(tx, { actorId: admin.id, action: audit.AUDIT.SERVICE_UPDATED, entityType: "Service", entityId: id, ip: ctx.ip, metadata: { before: snapshot(before), after: snapshot(after) } });
    if (before.departmentId !== after.departmentId) {
      await audit.record(tx, { actorId: admin.id, action: audit.AUDIT.SERVICE_ROUTING_CHANGED, entityType: "Service", entityId: id, ip: ctx.ip, metadata: { service: after.name, from: before.department.name, to: after.department.name } });
    }
    return serviceDto(after);
  }).catch(nameTaken("service"));
}
