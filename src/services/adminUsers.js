import { prisma } from "../config/db.js";
import { badRequest, conflict, forbidden, notFound } from "../utils/AppError.js";
import { pageArgs, pageMeta } from "../utils/pagination.js";
import { userDto } from "./serializers.js";
import { destroyAllSessionsForUser } from "./sessionService.js";
import * as audit from "./auditService.js";

const include = { department: { select: { id: true, name: true } } };

export async function listUsers(query) {
  const where = {
    ...(query.role ? { role: query.role } : {}),
    ...(query.q ? { OR: [{ name: { contains: query.q, mode: "insensitive" } }, { email: { contains: query.q, mode: "insensitive" } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({ where, include, orderBy: [{ createdAt: "asc" }, { id: "asc" }], ...pageArgs(query) }),
  ]);
  return { data: rows.map(userDto), pagination: pageMeta(query, total) };
}

// Safety rules shared by every user-changing operation.
function assertNotSelf(admin, target) {
  if (admin.id === target.id) throw forbidden("You cannot change your own account here. Ask another administrator.", "CANNOT_MODIFY_SELF");
}
async function assertNotLastAdmin(tx, target) {
  if (target.role !== "ADMIN" || !target.isActive) return;
  const others = await tx.user.count({ where: { role: "ADMIN", isActive: true, id: { not: target.id } } });
  if (others === 0) throw conflict("The system must always keep at least one active administrator.", "LAST_ADMIN");
}
async function activeDepartment(tx, id) {
  const d = await tx.department.findUnique({ where: { id } });
  if (!d || !d.isActive) throw badRequest("Choose an active department.", "INVALID_DEPARTMENT");
  return d;
}
const getTarget = async (tx, id) => (await tx.user.findUnique({ where: { id }, include })) ?? (() => { throw notFound("User not found."); })();

export async function changeRole(cfg, admin, id, { role, departmentId }, ctx) {
  return prisma.$transaction(async (tx) => {
    const target = await getTarget(tx, id);
    assertNotSelf(admin, target);
    if (target.role === role) throw conflict("That user already has this role.", "NO_CHANGE");
    if (role === "STAFF" && !departmentId) throw badRequest("Choose a department for staff members.", "DEPARTMENT_REQUIRED");
    if (role === "STAFF") await activeDepartment(tx, departmentId);
    if (role !== "STUDENT" && cfg.REQUIRE_EMAIL_VERIFICATION && !target.emailVerifiedAt) {
      throw conflict("This user has not verified their email address yet, so they cannot be given a privileged role.", "EMAIL_NOT_VERIFIED");
    }
    await assertNotLastAdmin(tx, target);
    const updated = await tx.user.update({ where: { id }, data: { role, departmentId: role === "STAFF" ? departmentId : null }, include });
    await audit.record(tx, {
      actorId: admin.id, action: audit.AUDIT.USER_ROLE_CHANGED, entityType: "User", entityId: id, ip: ctx.ip,
      metadata: { from: target.role, to: role, fromDepartment: target.department?.name ?? null, toDepartment: updated.department?.name ?? null },
    });
    return userDto(updated);
  });
}

export async function changeDepartment(admin, id, { departmentId }, ctx) {
  return prisma.$transaction(async (tx) => {
    const target = await getTarget(tx, id);
    assertNotSelf(admin, target);
    if (target.role !== "STAFF") throw conflict("Only staff members belong to a department.", "NOT_STAFF");
    if (target.departmentId === departmentId) throw conflict("That staff member is already in this department.", "NO_CHANGE");
    await activeDepartment(tx, departmentId);
    const updated = await tx.user.update({ where: { id }, data: { departmentId }, include });
    await audit.record(tx, { actorId: admin.id, action: audit.AUDIT.USER_DEPARTMENT_CHANGED, entityType: "User", entityId: id, ip: ctx.ip, metadata: { from: target.department?.name, to: updated.department.name } });
    return userDto(updated);
  });
}

export async function setActive(admin, id, isActive, ctx) {
  return prisma.$transaction(async (tx) => {
    const target = await getTarget(tx, id);
    assertNotSelf(admin, target);
    if (target.isActive === isActive) throw conflict("The account is already in that state.", "NO_CHANGE");
    if (!isActive) await assertNotLastAdmin(tx, target);
    const updated = await tx.user.update({ where: { id }, data: { isActive }, include });
    if (!isActive) await destroyAllSessionsForUser(tx, id); // a disabled user is logged out everywhere at once
    await audit.record(tx, { actorId: admin.id, action: audit.AUDIT.USER_STATUS_CHANGED, entityType: "User", entityId: id, ip: ctx.ip, metadata: { isActive } });
    return userDto(updated);
  });
}
