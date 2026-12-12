// SESSIONS.
// After login we create a random token, send it to the browser in an HTTP-only cookie, and store
// ONLY ITS SHA-256 HASH in the database. If the database leaked, the stored hashes could not be
// used to impersonate anybody. A session dies when: it is logged out, it passes its absolute
// expiry, it is idle too long, or the account is deactivated.
import { prisma } from "../config/db.js";
import { randomToken, sha256 } from "../utils/crypto.js";

// "__Host-" is a browser-enforced prefix: the cookie MUST be Secure, have Path=/ and have NO Domain
// attribute, so it can only ever belong to the exact site that set it. It needs HTTPS, so it is
// used only when cookies are Secure (production).
export const cookieName = (cfg) => (cfg.COOKIE_SECURE ? "__Host-ssrmis_sid" : "ssrmis_sid");

export const cookieOptions = (cfg) => ({
  httpOnly: true, // JavaScript on the page cannot read it (protects against XSS theft)
  secure: cfg.COOKIE_SECURE, // only sent over HTTPS in production
  sameSite: "lax", // not sent on cross-site POSTs (CSRF protection); fine because the proxy makes us same-site
  path: "/",
});

export function setSessionCookie(res, cfg, rawToken) {
  res.cookie(cookieName(cfg), rawToken, { ...cookieOptions(cfg), maxAge: cfg.SESSION_ABSOLUTE_HOURS * 3600 * 1000 });
}
export function clearSessionCookie(res, cfg) {
  res.clearCookie(cookieName(cfg), cookieOptions(cfg));
}

export async function createSession(userId, cfg, ctx = {}) {
  const rawToken = randomToken(32);
  const csrfToken = randomToken(24);
  // Housekeeping: remove this user's expired sessions.
  await prisma.session.deleteMany({ where: { userId, expiresAt: { lt: new Date() } } });
  await prisma.session.create({
    data: {
      userId,
      tokenHash: sha256(rawToken),
      csrfToken,
      userAgent: ctx.userAgent ?? null,
      ip: ctx.ip ?? null,
      expiresAt: new Date(Date.now() + cfg.SESSION_ABSOLUTE_HOURS * 3600 * 1000),
    },
  });
  return { rawToken, csrfToken };
}

const userInclude = { department: { select: { id: true, name: true } } };

// Returns { session, user } or null when the token is unknown/expired/idle/for a disabled user.
export async function findValidSession(rawToken, cfg) {
  if (!rawToken || typeof rawToken !== "string") return null;
  const session = await prisma.session.findUnique({ where: { tokenHash: sha256(rawToken) }, include: { user: { include: userInclude } } });
  if (!session) return null;
  const now = Date.now();
  const idleLimit = session.lastSeenAt.getTime() + cfg.SESSION_IDLE_MINUTES * 60 * 1000;
  if (session.expiresAt.getTime() <= now || idleLimit <= now || !session.user.isActive) {
    await prisma.session.deleteMany({ where: { id: session.id } });
    return null;
  }
  if (now - session.lastSeenAt.getTime() > 60_000) {
    await prisma.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date() } });
  }
  return { session, user: session.user };
}

export const destroySession = (sessionId) => prisma.session.deleteMany({ where: { id: sessionId } });
export const destroyAllSessionsForUser = (db, userId) => db.session.deleteMany({ where: { userId } });
