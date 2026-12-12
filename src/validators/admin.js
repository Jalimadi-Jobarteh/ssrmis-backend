import { z } from "zod";
import { pagination, searchText, statusEnum, idParam, emptyToUndefined } from "./common.js";

const roleEnum = z.enum(["STUDENT", "STAFF", "ADMIN"]);
const date = z.coerce.date();

export const userIdParams = z.object({ id: z.string().uuid() });
export const numericIdParams = z.object({ id: idParam });

export const usersQuery = z.object({ ...pagination, q: searchText, role: emptyToUndefined(roleEnum) });
export const roleBody = z.object({ role: roleEnum, departmentId: z.number().int().positive().optional() });
export const userDepartmentBody = z.object({ departmentId: z.number().int().positive() });
export const userStatusBody = z.object({ isActive: z.boolean() });

const name = z.string().trim().min(2).max(100);
export const departmentCreateBody = z.object({ name });
export const departmentUpdateBody = z.object({ name: name.optional(), isActive: z.boolean().optional() }).refine((v) => Object.keys(v).length > 0, "Nothing to update.");

export const serviceCreateBody = z.object({
  name,
  description: z.string().trim().max(500).default(""),
  departmentId: z.number().int().positive(),
});
export const serviceUpdateBody = z
  .object({ name: name.optional(), description: z.string().trim().max(500).optional(), departmentId: z.number().int().positive().optional(), isActive: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, "Nothing to update.");

export const auditQuery = z.object({
  ...pagination,
  action: emptyToUndefined(z.string().trim().max(60)),
  actorId: emptyToUndefined(z.string().uuid()),
  entityType: emptyToUndefined(z.string().trim().max(40)),
  from: emptyToUndefined(date),
  to: emptyToUndefined(date),
});

export const adminRequestsQuery = z.object({
  ...pagination,
  q: searchText,
  status: emptyToUndefined(statusEnum),
  departmentId: emptyToUndefined(z.coerce.number().int().positive()),
  serviceId: emptyToUndefined(z.coerce.number().int().positive()),
});

export const reopenBody = z.object({ reason: z.string().trim().min(10, "Explain why this request is being reopened (at least 10 characters).").max(1000) });
