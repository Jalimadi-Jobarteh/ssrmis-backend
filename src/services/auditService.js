// AUDIT LOGGING.
// record() takes a database client as its first argument. Pass a TRANSACTION client (tx) to make
// the audit entry part of the same all-or-nothing unit as the change it describes: if the change
// fails and rolls back, the audit entry disappears too, and vice versa.
// Audit rows are append-only: there is no update/delete code anywhere, no endpoint that could
// modify them, and a database trigger (see migration "integrity_guards") refuses UPDATE/DELETE.

export const AUDIT = {
  LOGIN_SUCCESS: "AUTH_LOGIN_SUCCESS",
  LOGIN_FAILED: "AUTH_LOGIN_FAILED",
  LOGOUT: "AUTH_LOGOUT",
  USER_REGISTERED: "USER_REGISTERED",
  EMAIL_VERIFIED: "EMAIL_VERIFIED",
  VERIFICATION_RESENT: "EMAIL_VERIFICATION_RESENT",
  USER_ROLE_CHANGED: "USER_ROLE_CHANGED",
  USER_DEPARTMENT_CHANGED: "USER_DEPARTMENT_CHANGED",
  USER_STATUS_CHANGED: "USER_STATUS_CHANGED",
  DEPARTMENT_CREATED: "DEPARTMENT_CREATED",
  DEPARTMENT_UPDATED: "DEPARTMENT_UPDATED",
  SERVICE_CREATED: "SERVICE_CREATED",
  SERVICE_UPDATED: "SERVICE_UPDATED",
  SERVICE_ROUTING_CHANGED: "SERVICE_ROUTING_CHANGED",
  REQUEST_SUBMITTED: "REQUEST_SUBMITTED",
  REQUEST_STATUS_CHANGED: "REQUEST_STATUS_CHANGED",
  REQUEST_REOPENED: "REQUEST_REOPENED",
  REQUEST_VIEWED_BY_ADMIN: "REQUEST_VIEWED_BY_ADMIN",
  DOCUMENT_UPLOADED: "DOCUMENT_UPLOADED",
  DOCUMENT_DOWNLOADED: "DOCUMENT_DOWNLOADED",
  NOTIFICATION_FAILED: "NOTIFICATION_FAILED",
  SYSTEM_SEED: "SYSTEM_SEED",
};

export function record(db, { actorId = null, action, entityType = null, entityId = null, metadata = null, ip = null }) {
  return db.auditLog.create({
    data: {
      actorId,
      action,
      entityType,
      entityId: entityId === null ? null : String(entityId),
      metadata: metadata ?? undefined,
      ip,
    },
  });
}
