// NOTIFICATIONS run AFTER the database change has been committed and never block or break it.
// If the email provider fails we do not pretend it worked: the failure is logged (without personal
// data) and recorded in the audit trail so an administrator can see it.
import { prisma } from "../config/db.js";
import { logger } from "../config/logger.js";
import { getMailer } from "./mail/index.js";
import * as templates from "./mail/templates.js";
import * as audit from "./auditService.js";
import { formatReference } from "../utils/reference.js";

const pending = new Set();
// Lets tests (and graceful shutdown) wait until every in-flight email has finished.
export const idle = () => Promise.allSettled([...pending]);

function dispatch(cfg, { kind, to, build, requestId = null }) {
  const job = (async () => {
    try {
      await getMailer(cfg).send({ to, ...build() });
    } catch (err) {
      logger.error({ kind, requestId, errName: err?.name, errCode: err?.code }, "email notification failed");
      try {
        await audit.record(prisma, { action: audit.AUDIT.NOTIFICATION_FAILED, entityType: requestId ? "ServiceRequest" : null, entityId: requestId, metadata: { kind } });
      } catch { /* never let notification bookkeeping crash the process */ }
    }
  })();
  pending.add(job);
  job.finally(() => pending.delete(job));
  return job;
}

export function sendVerificationEmail(cfg, { user, rawToken }) {
  const link = `${cfg.FRONTEND_URL}/verify-email?token=${encodeURIComponent(rawToken)}`;
  return dispatch(cfg, { kind: "verify-email", to: user.email, build: () => templates.verifyEmail({ name: user.name, link, ttlHours: cfg.EMAIL_VERIFICATION_TTL_HOURS }) });
}

// `request` must include service and student.
export function sendRequestUpdate(cfg, { request, status, note, reopened = false }) {
  return dispatch(cfg, {
    kind: reopened ? "request-reopened" : `request-${status.toLowerCase()}`,
    to: request.student.email,
    requestId: request.id,
    build: () => templates.requestUpdate({ name: request.student.name, reference: formatReference(request.id), service: request.service.name, status, note, reopened, appUrl: cfg.FRONTEND_URL }),
  });
}
