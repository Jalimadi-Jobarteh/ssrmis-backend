import { describe, it, expect, beforeEach } from "vitest";
import supertest from "supertest";
import { world, loginAs, defaultApp, createApp, createUser, uniqueEmail, PASSWORD, prisma, memoryMailer, notifications } from "./helpers.js";

const app = () => supertest(defaultApp());
const registerBody = (over = {}) => ({ name: "Aminata Jallow", email: uniqueEmail("reg"), password: "Valid-pass-123", confirmPassword: "Valid-pass-123", ...over });
const tokenFromMail = (i = -1) => decodeURIComponent(memoryMailer.outbox.at(i).text.match(/verify-email\?token=([^\s]+)/)[1]);

describe("registration", () => {
  beforeEach(world);

  it("creates a STUDENT account, hashes the password, never returns the hash, and sends a verification email", async () => {
    const body = registerBody();
    const res = await app().post("/api/auth/register").send(body);
    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({ name: "Aminata Jallow", email: body.email, role: "STUDENT", emailVerified: false });
    expect(res.body.data.verificationRequired).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$argon2/);

    const row = await prisma.user.findUnique({ where: { email: body.email } });
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);
    expect(row.passwordHash).not.toContain(body.password);
    await notifications.idle();
    expect(memoryMailer.outbox).toHaveLength(1);
    expect(memoryMailer.outbox[0].to).toBe(body.email);
  });

  it("cannot be used to create staff or administrator accounts, even if the client lies", async () => {
    const body = registerBody({ role: "ADMIN", departmentId: 1, isActive: true, emailVerifiedAt: new Date().toISOString() });
    const res = await app().post("/api/auth/register").send(body);
    expect(res.status).toBe(201);
    const row = await prisma.user.findUnique({ where: { email: body.email } });
    expect(row.role).toBe("STUDENT");
    expect(row.departmentId).toBeNull();
    expect(row.emailVerifiedAt).toBeNull();
  });

  it("rejects a duplicate email, ignoring letter case", async () => {
    const body = registerBody();
    expect((await app().post("/api/auth/register").send(body)).status).toBe(201);
    const dup = await app().post("/api/auth/register").send({ ...body, email: body.email.toUpperCase() });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("EMAIL_TAKEN");
  });

  it.each([
    ["short password", { password: "Ab1", confirmPassword: "Ab1" }],
    ["no digit", { password: "abcdefghijkl", confirmPassword: "abcdefghijkl" }],
    ["no letter", { password: "1234567890123", confirmPassword: "1234567890123" }],
    ["common password", { password: "password123", confirmPassword: "password123" }],
    ["mismatched confirmation", { confirmPassword: "Different-pass-1" }],
    ["invalid email", { email: "not-an-email" }],
    ["missing name", { name: " " }],
  ])("rejects %s with a 400 validation error", async (_label, over) => {
    const res = await app().post("/api/auth/register").send(registerBody(over));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("accepts ANY email domain by default", async () => {
    const res = await app().post("/api/auth/register").send(registerBody({ email: uniqueEmail("any").replace("example.test", "gmail.com") }));
    expect(res.status).toBe(201);
  });

  it("enforces ALLOWED_EMAIL_DOMAINS when configured (no hard-coded domain)", async () => {
    const restricted = supertest(createApp({ ALLOWED_EMAIL_DOMAINS: ["utg.edu.gm"] }));
    const bad = await restricted.post("/api/auth/register").send(registerBody({ email: "someone@gmail.com" }));
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("EMAIL_DOMAIN_NOT_ALLOWED");
    const good = await restricted.post("/api/auth/register").send(registerBody({ email: "student@UTG.edu.gm" }));
    expect(good.status).toBe(201);
    // a look-alike domain must not slip through
    const trick = await restricted.post("/api/auth/register").send(registerBody({ email: "x@utg.edu.gm.evil.com" }));
    expect(trick.status).toBe(400);
  });

  it("publishes the policy through /api/config so the UI can show it", async () => {
    const res = await supertest(createApp({ ALLOWED_EMAIL_DOMAINS: ["utg.edu.gm"] })).get("/api/config");
    expect(res.body.data.allowedEmailDomains).toEqual(["utg.edu.gm"]);
    expect(res.body.data.emailVerificationRequired).toBe(true);
  });
});

describe("email verification", () => {
  beforeEach(world);

  it("blocks login until the email is verified, then allows it", async () => {
    const body = registerBody();
    await app().post("/api/auth/register").send(body);
    await notifications.idle();
    const blocked = await app().post("/api/auth/login").send({ email: body.email, password: body.password });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("EMAIL_NOT_VERIFIED");

    const verify = await app().post("/api/auth/verify-email").send({ token: tokenFromMail() });
    expect(verify.status).toBe(200);
    const ok = await app().post("/api/auth/login").send({ email: body.email, password: body.password });
    expect(ok.status).toBe(200);
    expect((await prisma.user.findUnique({ where: { email: body.email } })).emailVerifiedAt).not.toBeNull();
  });

  it("a verification link works only once", async () => {
    await app().post("/api/auth/register").send(registerBody());
    await notifications.idle();
    const token = tokenFromMail();
    expect((await app().post("/api/auth/verify-email").send({ token })).status).toBe(200);
    const again = await app().post("/api/auth/verify-email").send({ token });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe("INVALID_OR_EXPIRED_TOKEN");
  });

  it("rejects expired and unknown tokens", async () => {
    await app().post("/api/auth/register").send(registerBody());
    await notifications.idle();
    const token = tokenFromMail();
    await prisma.emailVerificationToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await app().post("/api/auth/verify-email").send({ token })).status).toBe(400);
    expect((await app().post("/api/auth/verify-email").send({ token: "x".repeat(43) })).status).toBe(400);
  });

  it("resend is silent about unknown accounts, sends a fresh link for real ones, and has a cooldown", async () => {
    const body = registerBody();
    await app().post("/api/auth/register").send(body);
    await notifications.idle();
    const first = tokenFromMail();
    const unknown = await app().post("/api/auth/resend-verification").send({ email: "nobody@example.test" });
    expect(unknown.status).toBe(202);
    expect(memoryMailer.outbox).toHaveLength(1);

    // inside the cooldown nothing new is sent
    await app().post("/api/auth/resend-verification").send({ email: body.email });
    await notifications.idle();
    expect(memoryMailer.outbox).toHaveLength(1);

    // after the cooldown a new link is sent and the old one stops working
    await prisma.emailVerificationToken.updateMany({ data: { createdAt: new Date(Date.now() - 120_000) } });
    await app().post("/api/auth/resend-verification").send({ email: body.email });
    await notifications.idle();
    expect(memoryMailer.outbox).toHaveLength(2);
    expect((await app().post("/api/auth/verify-email").send({ token: first })).status).toBe(400);
    expect((await app().post("/api/auth/verify-email").send({ token: tokenFromMail() })).status).toBe(200);
  });

  it("verification can be switched off by configuration", async () => {
    const open = supertest(createApp({ REQUIRE_EMAIL_VERIFICATION: false }));
    const body = registerBody();
    const reg = await open.post("/api/auth/register").send(body);
    expect(reg.body.data.verificationRequired).toBe(false);
    expect((await open.post("/api/auth/login").send({ email: body.email, password: body.password })).status).toBe(200);
  });
});

describe("login, session restoration and logout", () => {
  let w;
  beforeEach(async () => { w = await world(); });

  it("logs in, sets an HTTP-only cookie and never puts the session token in the body", async () => {
    const res = await app().post("/api/auth/login").send({ email: w.student.email, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ id: w.student.id, role: "STUDENT" });
    expect(res.body.data.csrfToken).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|tokenHash/);
    const cookie = res.headers["set-cookie"][0];
    expect(cookie).toMatch(/^ssrmis_sid=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    // the DB stores only a hash, never the cookie value itself
    const raw = cookie.split(";")[0].split("=")[1];
    const sessions = await prisma.session.findMany();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].tokenHash).not.toBe(raw);
    expect(sessions[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const wrong = await app().post("/api/auth/login").send({ email: w.student.email, password: "Wrong-password-1" });
    const unknown = await app().post("/api/auth/login").send({ email: "ghost@example.test", password: "Wrong-password-1" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(wrong.headers["set-cookie"]).toBeUndefined();
  });

  it("rejects login for a disabled account", async () => {
    const u = await createUser({ isActive: false });
    const res = await app().post("/api/auth/login").send({ email: u.email, password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("ACCOUNT_DISABLED");
  });

  it("restores the session after a 'page refresh' (GET /me with the cookie)", async () => {
    const c = await loginAs(w.registry);
    const me = await c.get("/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.data.user).toMatchObject({ email: w.registry.email, role: "STAFF", department: { name: "Registry" } });
    expect(me.body.data.csrfToken).toBe(c.csrf);
  });

  it("GET /me without a cookie is 401", async () => {
    const res = await app().get("/api/auth/me");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("rejects a forged or random session cookie", async () => {
    const res = await app().get("/api/auth/me").set("Cookie", "ssrmis_sid=" + "A".repeat(43));
    expect(res.status).toBe(401);
  });

  it("logout destroys the session on the server: the old cookie stops working", async () => {
    const c = await loginAs(w.student);
    const out = await c.post("/api/auth/logout", {});
    expect(out.status).toBe(200);
    expect(out.headers["set-cookie"][0]).toMatch(/ssrmis_sid=;/);
    expect(await prisma.session.count()).toBe(0);
    expect((await c.get("/api/auth/me")).status).toBe(401);
  });

  it("a copied session cookie is useless after logout (replay attack)", async () => {
    const login = await app().post("/api/auth/login").send({ email: w.student.email, password: PASSWORD });
    const cookie = login.headers["set-cookie"][0].split(";")[0];
    const csrf = login.body.data.csrfToken;
    expect((await app().get("/api/auth/me").set("Cookie", cookie)).status).toBe(200);
    await app().post("/api/auth/logout").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({});
    expect((await app().get("/api/auth/me").set("Cookie", cookie)).status).toBe(401);
  });

  it("logout needs the CSRF token while a session exists", async () => {
    const login = await app().post("/api/auth/login").send({ email: w.student.email, password: PASSWORD });
    const cookie = login.headers["set-cookie"][0].split(";")[0];
    const res = await app().post("/api/auth/logout").set("Cookie", cookie).send({});
    expect(res.status).toBe(403);
    expect(await prisma.session.count()).toBe(1);
  });

  it("logout with an already-expired session still succeeds and clears the cookie", async () => {
    const res = await app().post("/api/auth/logout").set("Cookie", "ssrmis_sid=" + "B".repeat(43)).send({});
    expect(res.status).toBe(200);
    expect(res.headers["set-cookie"][0]).toMatch(/ssrmis_sid=;/);
  });

  it("every login creates a NEW session (no session fixation)", async () => {
    const a = await app().post("/api/auth/login").send({ email: w.student.email, password: PASSWORD });
    const b = await app().post("/api/auth/login").send({ email: w.student.email, password: PASSWORD });
    expect(a.headers["set-cookie"][0].split(";")[0]).not.toBe(b.headers["set-cookie"][0].split(";")[0]);
    expect(await prisma.session.count()).toBe(2);
  });

  it("sessions expire after the idle timeout", async () => {
    const c = await loginAs(w.student);
    await prisma.session.updateMany({ data: { lastSeenAt: new Date(Date.now() - 3 * 3600_000) } });
    const res = await c.get("/api/auth/me");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("SESSION_EXPIRED");
    expect(await prisma.session.count()).toBe(0);
  });

  it("sessions expire at the absolute limit even if used constantly", async () => {
    const c = await loginAs(w.student);
    await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await c.get("/api/auth/me")).body.error.code).toBe("SESSION_EXPIRED");
  });

  it("a deactivated account loses access immediately", async () => {
    const c = await loginAs(w.student);
    await prisma.user.update({ where: { id: w.student.id }, data: { isActive: false } });
    expect((await c.get("/api/auth/me")).status).toBe(401);
  });

  it("role changes take effect on the very next request (role is read from the database, not the cookie)", async () => {
    const c = await loginAs(w.student);
    expect((await c.get("/api/admin/dashboard")).status).toBe(403);
    await prisma.user.update({ where: { id: w.student.id }, data: { role: "ADMIN" } });
    expect((await c.get("/api/admin/dashboard")).status).toBe(200);
  });
});

describe("login rate limiting", () => {
  it("slows down guessing for one account without blocking others", async () => {
    const w = await world();
    const limited = supertest(createApp({ LOGIN_RATE_MAX: 3 }));
    const bad = (email) => limited.post("/api/auth/login").send({ email, password: "Wrong-password-1" });
    for (let i = 0; i < 3; i++) expect((await bad(w.student.email)).status).toBe(401);
    const blocked = await bad(w.student.email);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMITED");
    // even the CORRECT password is refused during the lockout window
    expect((await limited.post("/api/auth/login").send({ email: w.student.email, password: PASSWORD })).status).toBe(429);
    // a different account from the same IP is unaffected
    expect((await bad(w.student2.email)).status).toBe(401);
  });
});

describe("unauthenticated access to protected endpoints", () => {
  it.each([
    ["get", "/api/requests/my"], ["get", "/api/requests/1"], ["post", "/api/requests"], ["post", "/api/requests/1/comments"],
    ["get", "/api/staff/requests"], ["patch", "/api/staff/requests/1/status"],
    ["get", "/api/admin/dashboard"], ["get", "/api/admin/users"], ["get", "/api/admin/audit-logs"], ["get", "/api/admin/requests"],
    ["get", "/api/services"],
  ])("%s %s -> 401", async (method, url) => {
    const res = await supertest(defaultApp())[method](url);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });
});
