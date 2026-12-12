import { prisma } from "../config/db.js";
import { AppError, conflict } from "../utils/AppError.js";
import { randomToken, sha256 } from "../utils/crypto.js";
import { hashPassword, verifyPassword, DUMMY_HASH } from "./passwordService.js";
import { createSession } from "./sessionService.js";
import * as audit from "./auditService.js";
import * as notifications from "./notificationService.js";

const RESEND_COOLDOWN_MS = 60_000;

// ---- Email domain policy (configured with ALLOWED_EMAIL_DOMAINS; empty = any domain) ----

// The text after the LAST "@", exactly as typed. (Using the last "@" means "a@utg.edu.gm@evil.com" is
// judged as "evil.com", never as "utg.edu.gm".)
function rawDomain(email) {
  const text = String(email ?? "").trim();
  const at = text.lastIndexOf("@");
  return at === -1 ? "" : text.slice(at + 1);
}

// The domain of an address, lower-cased.
export const emailDomain = (email) => rawDomain(email).toLowerCase();

// The configured list, normalised: trimmed, lower-cased, without a leading "@", without empty entries.
function configuredDomains(cfg) {
  return (cfg.ALLOWED_EMAIL_DOMAINS ?? []).map((d) => String(d).trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
}

// true = this address may use the application. The WHOLE domain must equal an allowed domain:
// "utg.edu.gm" matches "UTG.EDU.GM", but not "mail.utg.edu.gm", "utg.edu.gm.evil.com" or "xutg.edu.gm".
// Non-ASCII characters are refused outright, so look-alike letters (e.g. Cyrillic "u") cannot pass.
export function isEmailDomainAllowed(cfg, email) {
  const allowed = configuredDomains(cfg);
  if (allowed.length === 0) return true;
  const raw = rawDomain(email);
  // ASCII is checked BEFORE lower-casing, because lower-casing can turn a look-alike into a plain letter
  // (for example the Kelvin sign "K" becomes "k").
  return raw !== "" && /^[\x21-\x7e]+$/.test(raw) && allowed.includes(raw.toLowerCase());
}

// Throws when the address is not allowed. `action` only changes the wording and HTTP status:
//   "register" -> 400 (as before)      "login" -> 403
export function assertEmailDomainAllowed(cfg, email, action = "register") {
  if (isEmailDomainAllowed(cfg, email)) return;
  const list = configuredDomains(cfg).join(", ");
  if (action === "login") {
    throw new AppError(403, "EMAIL_DOMAIN_NOT_ALLOWED", `Only accounts with these email domains can use this application: ${list}.`);
  }
  throw new AppError(400, "EMAIL_DOMAIN_NOT_ALLOWED", `Registration is limited to these email domains: ${list}.`);
}

async function issueVerificationToken(db, userId, cfg) {
  await db.emailVerificationToken.deleteMany({ where: { userId, usedAt: null } });
  const raw = randomToken(32);
  await db.emailVerificationToken.create({
    data: { userId, tokenHash: sha256(raw), expiresAt: new Date(Date.now() + cfg.EMAIL_VERIFICATION_TTL_HOURS * 3600 * 1000) },
  });
  return raw;
}

// PUBLIC registration can ONLY ever create a STUDENT. The role is not read from the request at all.
export async function register(cfg, { name, email, password }, ctx) {
  assertEmailDomainAllowed(cfg, email);
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    throw conflict("That email is already registered.", "EMAIL_TAKEN");
  }
  const passwordHash = await hashPassword(password);
  let rawToken = null;
  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({ data: { name, email, passwordHash, role: "STUDENT" }, include: { department: true } });
    if (cfg.REQUIRE_EMAIL_VERIFICATION) rawToken = await issueVerificationToken(tx, created.id, cfg);
    await audit.record(tx, { actorId: created.id, action: audit.AUDIT.USER_REGISTERED, entityType: "User", entityId: created.id, ip: ctx.ip, metadata: { verificationRequired: cfg.REQUIRE_EMAIL_VERIFICATION } });
    return created;
  });
  if (rawToken) notifications.sendVerificationEmail(cfg, { user, rawToken });
  return { user, verificationRequired: cfg.REQUIRE_EMAIL_VERIFICATION };
}

export async function verifyEmail(cfg, rawToken, ctx) {
  const tokenHash = sha256(rawToken);
  await prisma.$transaction(async (tx) => {
    // One atomic statement: only an unused, unexpired token can be consumed, exactly once.
    const used = await tx.emailVerificationToken.updateMany({ where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
    if (used.count !== 1) throw new AppError(400, "INVALID_OR_EXPIRED_TOKEN", "This verification link is invalid or has expired. You can request a new one from the login page.");
    const token = await tx.emailVerificationToken.findUnique({ where: { tokenHash } });
    await tx.user.update({ where: { id: token.userId }, data: { emailVerifiedAt: new Date() } });
    await audit.record(tx, { actorId: token.userId, action: audit.AUDIT.EMAIL_VERIFIED, entityType: "User", entityId: token.userId, ip: ctx.ip });
  });
}

// Always behaves the same from the outside, so it cannot be used to discover registered emails.
export async function resendVerification(cfg, email, ctx) {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.isActive || user.emailVerifiedAt || !cfg.REQUIRE_EMAIL_VERIFICATION) return;
  const last = await prisma.emailVerificationToken.findFirst({ where: { userId: user.id }, orderBy: { createdAt: "desc" } });
  if (last && Date.now() - last.createdAt.getTime() < RESEND_COOLDOWN_MS) return;
  const rawToken = await prisma.$transaction(async (tx) => {
    const t = await issueVerificationToken(tx, user.id, cfg);
    await audit.record(tx, { actorId: user.id, action: audit.AUDIT.VERIFICATION_RESENT, entityType: "User", entityId: user.id, ip: ctx.ip });
    return t;
  });
  notifications.sendVerificationEmail(cfg, { user, rawToken });
}

export async function login(cfg, { email, password }, ctx) {
  const user = await prisma.user.findUnique({ where: { email }, include: { department: true } });
  // The domain policy applies to LOGIN too, so accounts that were created before the policy existed
  // (or with another domain) cannot get in. The rule is public and the answer is identical whether or not
  // the account exists, so this reveals nothing about which emails are registered.
  if (!isEmailDomainAllowed(cfg, email)) {
    await audit.record(prisma, { actorId: user?.id ?? null, action: audit.AUDIT.LOGIN_FAILED, entityType: "User", entityId: user?.id ?? null, ip: ctx.ip, metadata: { email, reason: "email_domain_not_allowed" } });
    assertEmailDomainAllowed(cfg, email, "login");
  }
  const passwordOk = await verifyPassword(user?.passwordHash ?? DUMMY_HASH, password);
  if (!user || !passwordOk) {
    await audit.record(prisma, { actorId: user?.id ?? null, action: audit.AUDIT.LOGIN_FAILED, entityType: "User", entityId: user?.id ?? null, ip: ctx.ip, metadata: { email, reason: "bad_credentials" } });
    throw new AppError(401, "INVALID_CREDENTIALS", "Wrong email or password.");
  }
  // From here on the caller proved they know the password, so specific messages are safe.
  if (!user.isActive) {
    await audit.record(prisma, { actorId: user.id, action: audit.AUDIT.LOGIN_FAILED, entityType: "User", entityId: user.id, ip: ctx.ip, metadata: { reason: "account_disabled" } });
    throw new AppError(403, "ACCOUNT_DISABLED", "This account has been disabled. Contact the administrator.");
  }
  if (cfg.REQUIRE_EMAIL_VERIFICATION && !user.emailVerifiedAt) {
    await audit.record(prisma, { actorId: user.id, action: audit.AUDIT.LOGIN_FAILED, entityType: "User", entityId: user.id, ip: ctx.ip, metadata: { reason: "email_not_verified" } });
    throw new AppError(403, "EMAIL_NOT_VERIFIED", "Please confirm your email address first. Check your inbox for the verification link.");
  }
  // A brand-new session is created at every login (this prevents "session fixation").
  const { rawToken, csrfToken } = await createSession(user.id, cfg, ctx);
  await audit.record(prisma, { actorId: user.id, action: audit.AUDIT.LOGIN_SUCCESS, entityType: "User", entityId: user.id, ip: ctx.ip });
  return { user, rawToken, csrfToken };
}
