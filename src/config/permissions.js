// ROLE-BASED ACCESS CONTROL (RBAC)
// Each role has an explicit list of permissions. A route declares which permission it needs and
// the middleware checks it against the user loaded from the DATABASE (never from the browser).
//
// Notice the deliberate separation:
//   - STAFF can PROCESS requests of their own department (change status, comment).
//   - ADMIN can MONITOR every request (read-only) and REOPEN final ones, but has NO processing
//     permissions. An admin cannot approve, reject or comment unless this table is changed.
// Permissions are only half of the story: "object level" checks (is this MY request? is this MY
// department's request?) happen in services/requestAccess.js.

export const PERMISSIONS = {
  STUDENT: [
    "request:submit",
    "request:read:own",
    "request:comment:own",
    "document:upload:own",
    "document:download:own",
  ],
  STAFF: [
    "request:read:department",
    "request:process",
    "request:comment:department",
    "document:download:department",
  ],
  ADMIN: [
    "request:monitor",
    "request:reopen",
    "admin:dashboard",
    "admin:users",
    "admin:departments",
    "admin:services",
    "admin:audit",
  ],
};

export const can = (user, permission) => !!user && (PERMISSIONS[user.role] ?? []).includes(permission);
