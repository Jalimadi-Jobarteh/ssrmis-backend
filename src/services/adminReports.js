import { prisma } from "../config/db.js";
import { STATUSES, FINAL_STATUSES } from "../config/lifecycle.js";
import { pageArgs, pageMeta } from "../utils/pagination.js";

// Every number comes straight from the database (COUNT / GROUP BY), nothing is stored or cached.
export async function dashboard() {
  const [byStatusRows, byServiceRows, byDeptRows, services, departments, usersByRole] = await Promise.all([
    prisma.serviceRequest.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.serviceRequest.groupBy({ by: ["serviceId"], _count: { _all: true } }),
    prisma.serviceRequest.groupBy({ by: ["departmentId", "status"], _count: { _all: true } }),
    prisma.service.findMany({ select: { id: true, name: true, isActive: true }, orderBy: { id: "asc" } }),
    prisma.department.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.user.groupBy({ by: ["role"], where: { isActive: true }, _count: { _all: true } }),
  ]);

  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of byStatusRows) byStatus[r.status] = r._count._all;
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
  const closed = FINAL_STATUSES.reduce((a, s) => a + byStatus[s], 0);

  const svcCount = new Map(byServiceRows.map((r) => [r.serviceId, r._count._all]));
  const byService = services.filter((s) => s.isActive || svcCount.has(s.id)).map((s) => ({ serviceId: s.id, name: s.name, count: svcCount.get(s.id) ?? 0 }));

  const byDepartment = departments.map((d) => {
    const rows = byDeptRows.filter((r) => r.departmentId === d.id);
    const sum = (f) => rows.filter(f).reduce((a, r) => a + r._count._all, 0);
    return { departmentId: d.id, name: d.name, total: sum(() => true), outstanding: sum((r) => !FINAL_STATUSES.includes(r.status)) };
  });

  const roleCount = (role) => usersByRole.find((r) => r.role === role)?._count._all ?? 0;
  return {
    totals: { total, outstanding: total - closed, approved: byStatus.APPROVED, rejected: byStatus.REJECTED },
    byStatus,
    byService,
    byDepartment,
    users: { students: roleCount("STUDENT"), staff: roleCount("STAFF"), admins: roleCount("ADMIN") },
  };
}

export async function listAuditLogs(query) {
  const where = {
    ...(query.action ? { action: query.action } : {}),
    ...(query.actorId ? { actorId: query.actorId } : {}),
    ...(query.entityType ? { entityType: query.entityType } : {}),
    ...(query.from || query.to ? { createdAt: { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) } } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], include: { actor: { select: { id: true, name: true, role: true } } }, ...pageArgs(query) }),
  ]);
  return {
    data: rows.map((a) => ({ id: a.id, action: a.action, entityType: a.entityType, entityId: a.entityId, metadata: a.metadata, ip: a.ip, createdAt: a.createdAt, actor: a.actor })),
    pagination: pageMeta(query, total),
  };
}
