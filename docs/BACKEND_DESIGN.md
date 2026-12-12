# SSRMIS Backend: Design and Decisions

This document explains *why* the backend is built the way it is. Read it before your defence.

## 1. The big picture

```
Browser (React)  ──HTTPS──►  Vercel  ──/api/* rewrite──►  Render: Express  ──►  Prisma  ──►  PostgreSQL
                                                              │
                                                              ├──► private object storage (documents)
                                                              └──► SMTP provider (emails)
```

Inside Express every request travels through the same layers, in this order:

| Layer | Folder | Job | Example |
|---|---|---|---|
| Security middleware | `src/app.js`, `middleware/` | Helmet headers, CORS, Origin check, rate limit | reject a POST from `evil.com` |
| Authentication | `middleware/auth.js` | *Who are you?* Session cookie → user from the database | `authenticate` |
| CSRF | `middleware/auth.js` | Is this write request really from our page? | `csrfProtection` |
| Authorization (role) | `config/permissions.js` | *May your role do this kind of thing?* | `requirePermission("request:process")` |
| Validation | `validators/`, `middleware/validate.js` | Is the input well-formed? (zod) | 2000-character limit |
| Controller | `controllers/` | Thin: read validated input, call a service, send JSON | |
| Service | `services/` | **All business rules.** Object-level authorization, transactions, audit | `requestService.changeStatus` |
| Database | Prisma → PostgreSQL | Storage, foreign keys, constraints, triggers | |

Why this split? A controller can be read in seconds; every rule that matters lives in one service
function you can test without HTTP; swapping a provider (email, storage) never touches business code.

## 2. Database design

```
Department 1───* Service            (Service.departmentId  = where NEW requests go)
Department 1───* User               (only STAFF have one)
Department 1───* ServiceRequest     (ServiceRequest.departmentId = SNAPSHOT at submission)
Service    1───* ServiceRequest
User       1───* ServiceRequest     (student)      User 1───* ServiceRequest (assignedStaff, optional)
ServiceRequest 1───* Comment        (author → User)
ServiceRequest 1───* RequestHistory (changedBy → User)
ServiceRequest 1───* Document       (uploadedBy → User)
User 1───* AuditLog (actor, optional)   User 1───* Session   User 1───* EmailVerificationToken
```

Key decisions

* **Relations by ID, never by text.** The old frontend stored `"Registry"` and `"Fatou Ceesay"` as strings, so
  renaming anything broke history. Now everything is a foreign key.
* **Routing snapshot.** `ServiceRequest.departmentId` is copied from `Service.departmentId` *when the request is
  created*. If an administrator re-routes a service tomorrow, old requests stay where they were. Test:
  `student.test.js → "department routing is a snapshot"`.
* **`ON DELETE RESTRICT` everywhere important.** PostgreSQL refuses to delete a user, department, service or request
  that other rows point to. Accounts are *deactivated*, never deleted. (Sessions and verification tokens cascade.)
* **Database CHECK constraints** (migration `integrity_guards`): STAFF must have a department, STUDENT/ADMIN must
  not; emails are lowercase; document size ≤ 2 MB. These protect the data even if application code has a bug.
* **Append-only tables.** A trigger makes PostgreSQL refuse UPDATE, DELETE and TRUNCATE on `AuditLog` and
  `RequestHistory`. There is also no API route that could do it. *Production hardening:* run the app with a database
  user that was never granted UPDATE/DELETE on those tables.
* **Enums** (`Role`, `RequestStatus`) are real PostgreSQL enums: a typo like `"DONE"` cannot be stored.
* **Indexes** on the queries the app actually runs: `(departmentId,status)` for the staff queue, `(studentId)` for
  "my requests", `(createdAt)`, and audit-log lookups.

### Transactions (all-or-nothing)

`prisma.$transaction(async (tx) => { ... })` makes several writes succeed or fail **together**.

* **Submit request** = request row + first history row + document row + audit row.
* **Change status** = status update + history row + audit row.
* **Role/department/service changes** = the change + its audit row.

The audit call receives the same `tx`, so if the audit insert fails the change is rolled back (and the reverse).
Files are different: object storage is not part of the database transaction, so the file is uploaded first and
**deleted again** if the transaction fails ("compensation"). Emails are sent only *after* commit.
Tests: `integrity.test.js` forces a failure at the audit step and at the history step and proves nothing is left behind.

**Concurrency.** Two staff clicking at once cannot both win: the UPDATE is
`WHERE id = ? AND status = <what I read>`. If it matches 0 rows the second user gets `409 STALE_STATUS`.

## 3. Authentication

1. **Register** (`POST /auth/register`): the role is not read from the request at all, so public sign-up can only
   ever create a STUDENT. Password → **Argon2id** (the salt and settings live inside the hash string).
2. **Email verification**: a random 256-bit token is emailed; only its **SHA-256 hash** is stored; single use,
   expires after 24 h (`EMAIL_VERIFICATION_TTL_HOURS`). Login is refused until verified
   (`REQUIRE_EMAIL_VERIFICATION=true`). Allowed domains are configuration (`ALLOWED_EMAIL_DOMAINS`, empty = any),
   nothing is hard-coded. The policy applies to **registration and login**: the domain after the last `@` must equal an
   allowed domain exactly (any letter case; no subdomains, no look-alikes, ASCII only). Accounts with other domains
   cannot log in, but are never deleted or changed.
3. **Login**: constant-time-ish (a dummy hash is checked for unknown emails), same message for wrong email and wrong
   password, a **new** session on every login.
4. **Session** = a random token in an **HttpOnly** cookie. The database stores only its hash. We use *server-side
   sessions instead of JWT* because logout, deactivating a user, and expiry then take effect **immediately**; a JWT
   cannot be revoked before it expires. Limits: 12 h absolute, 60 min idle.
5. **Every request** re-loads the user (role, department, isActive) from the database. The browser can never
   claim a role. Promote someone and it applies on their very next request.
6. **CSRF** (three layers): `SameSite=Lax` cookie; an `X-CSRF-Token` header that must equal the session's token (the
   token is returned by login and `/auth/me` and kept in memory only); and an `Origin` header check.
7. **Rate limiting**: login attempts are counted per *IP + email* (5 per 15 min).

### Why the Vercel proxy (and why cookies need it)

Vercel (`*.vercel.app`) and Render (`*.onrender.com`) are different sites. A cookie set by Render and used by a page on
Vercel is a *third-party cookie*, which Safari and increasingly Chrome block, so logins would randomly fail.
Instead the React app calls `/api/...` on **its own domain** and a Vercel *rewrite* forwards it to Render. To the browser
everything is one site: a first-party cookie, `SameSite=Lax` works, and in production the cookie is named
`__Host-ssrmis_sid` (the browser then *guarantees* it is Secure, `Path=/` and has no `Domain`).

Behind two proxies Express must be told how many to trust (`TRUST_PROXY=2`). Too low and every visitor appears to have
the proxy's IP, so **one** person's failed logins would block *everybody* (`proxy.test.js` demonstrates it). Too high
and visitors could fake their IP. Check it after deploying (see DEPLOYMENT docs, coming in Phase 7).

## 4. Role-based access control: two independent layers

**Layer 1: role permissions** (`config/permissions.js`): a plain table.

| Role | Can |
|---|---|
| STUDENT | submit, read/comment/upload/download on **own** requests |
| STAFF | read, **process** (status), comment, download for their **department** |
| ADMIN | **monitor** all requests (read-only), **reopen** final requests, manage users/departments/services, read audit logs |

An administrator is deliberately **not** a super-user: no `request:process`, no commenting, no document download.
Monitoring ≠ processing. Every admin look at a student's request is itself audit-logged. If the university
decides otherwise, it is a one-line change in that table (and the test that pins the table).

**Layer 2: object-level scope** (`services/requestAccess.js`): the rule becomes a database filter
(`studentId = me` or `departmentId = my department`). A request you may not see simply "does not exist" for you: **404,
not 403**, so ids cannot be probed. Staff also cannot process their *own* requests (conflict of interest).

`unit.test.js` tests each layer separately: a mutation test showed that one layer can mask a bug in the other.

## 5. The request lifecycle (`config/lifecycle.js`)

```
SUBMITTED → IN_PROGRESS → APPROVED | REJECTED   (final)
               ↕
         MORE_INFO_NEEDED
```
* Anything else is `409 INVALID_TRANSITION`. APPROVED/REJECTED are final.
* `MORE_INFO_NEEDED` and `REJECTED` require an explanation (the student is emailed it).
* **Reopen** (`POST /admin/requests/:id/reopen`): administrators only, final → IN_PROGRESS, reason ≥ 10 characters,
  written to history *and* audit log, student notified.
* A student's reply does not change the status; staff move it back to IN_PROGRESS.

## 6. API architecture

* REST, JSON, all under `/api`. Success: `{ data }` (+ `pagination` for lists). Failure:
  `{ error: { code, message, details? } }`. `code` is stable for the frontend; `message` is safe to show.
* Status codes: 400 validation, 401 not logged in, 403 not allowed, 404 not found / not yours, 409 rule violation,
  413/415 file problems, 429 rate limit.
* Lists are paginated (`page`, `pageSize` ≤ 100) and filterable (`q`, `status`, ...).
* Student and staff share `/requests/:id`, `/requests/:id/comments`, `/requests/:id/documents/:docId/download`
  (the service decides by role); staff-only actions live under `/staff`, admin-only under `/admin`.
  (The brief listed a separate staff comment route; one shared route avoids duplication.)
* One error handler (`middleware/errorHandler.js`) maps every failure to a safe response; raw database errors,
  stack traces and secrets never reach the client.

## 7. Uploads and email

* **Uploads**: ≤ 2 MB, PDF/JPG/PNG. The *content* is inspected (magic bytes), must match the declared type, and the
  storage key is a random UUID, so the user's file name can never influence a path. Files are stored privately; downloads
  are authorized, then either a 60-second signed URL (S3/R2) or a stream (local dev), always as attachment + `nosniff`.
* **Email** goes through a driver interface (`smtp`, `console`, `memory`). It is sent after commit; if the provider
  fails the request is **not** affected and an audit entry `NOTIFICATION_FAILED` is written (no personal data).
  The API never claims an email was sent.

## 8. What is verified and what is NOT

Verified by automated tests against a real PostgreSQL 16 (`npm test`) and by a live curl run: everything above except the items below.

**Not verified in the development sandbox. Please check on your machine:**

1. **Prisma migrations.** The sandbox could not download Prisma's migration engine, so `prisma migrate` never ran.
   `prisma/migrations/*/migration.sql` were written by hand in Prisma's format, applied to PostgreSQL 16, and the
   whole test-suite and seed ran on that schema. On your machine run, on an empty database,
   `npx prisma migrate deploy` then `npx prisma migrate dev` once. If it reports drift or wants to create a new migration,
   send me the output. (The CHECK constraints and triggers are outside Prisma's schema language, so keep the second file.)
2. **Real providers**: a real S3/R2 upload (only offline URL signing was tested) and a real SMTP delivery (only the
   failure path was tested).
3. **Vercel's rewrite** itself (the headers it adds were reproduced in tests; the real thing needs a deployment), and
   the correct `TRUST_PROXY` value on Render.
4. Rate-limit counters live in memory: fine for one server instance, not for several.
