// Policy under test: only addresses whose domain is EXACTLY "utg.edu.gm" (any letter case) may
// register or log in. The domain list comes from configuration (ALLOWED_EMAIL_DOMAINS), not from code.
import { describe, it, expect, beforeEach } from "vitest";
import supertest from "supertest";
import { world, createApp, createUser, uniqueEmail, PASSWORD, prisma, memoryMailer, notifications } from "./helpers.js";
import { assertEmailDomainAllowed, isEmailDomainAllowed, emailDomain } from "../src/services/authService.js";

const POLICY = { ALLOWED_EMAIL_DOMAINS: ["utg.edu.gm"] };
const policyApp = () => supertest(createApp(POLICY));
const openApp = () => supertest(createApp({ ALLOWED_EMAIL_DOMAINS: [] }));
const reg = (email, over = {}) => ({ name: "Aminata Jallow", email, password: "Valid-pass-123", confirmPassword: "Valid-pass-123", ...over });
const login = (app, email, password = PASSWORD) => app.post("/api/auth/login").send({ email, password });

describe("domain check function (pure logic)", () => {
  const cfg = (...d) => ({ ALLOWED_EMAIL_DOMAINS: d });

  it("accepts the exact domain in any letter case", () => {
    for (const e of ["a@utg.edu.gm", "A@UTG.EDU.GM", "a@Utg.Edu.Gm", "A.B@uTg.eDu.gM", " a@utg.edu.gm "]) expect(isEmailDomainAllowed(cfg("utg.edu.gm"), e), e).toBe(true);
  });

  it("rejects anything that is not exactly that domain (no partial or substring matches)", () => {
    for (const e of [
      "a@mail.utg.edu.gm",          // subdomain
      "a@xutg.edu.gm",              // prefix glued on
      "a@notutg.edu.gm",
      "a@utg.edu.gm.evil.com",      // allowed domain used as a prefix of another domain
      "a@evil.com.utg.edu.gm.evil.org",
      "a@utg.edu.gmx",              // suffix glued on
      "a@utg-edu.gm", "a@utg.edu.gn", "a@utg.edu", "a@edu.gm",
      "a@utg.edu.gm.",              // trailing dot
      "utg.edu.gm@gmail.com",       // allowed domain in the LOCAL part
      "a@utg.edu.gm@evil.com",      // two @ signs: judged by the last one
      "a@evil.com@utg.edu.gm.evil.com",
      "a@utg.edu.gm\u0000.evil.com",
      "a@\u0443tg.edu.gm",          // Cyrillic "у" look-alike
      "a@utg.edu.gm\u200b",         // zero-width space
      "utg.edu.gm", "", "@", "a@", undefined, null,
    ]) expect(isEmailDomainAllowed(cfg("utg.edu.gm"), e), JSON.stringify(e)).toBe(false);
  });

  it("when the list is empty or missing, every domain is allowed (policy off)", () => {
    expect(isEmailDomainAllowed(cfg(), "a@anything.org")).toBe(true);
    expect(isEmailDomainAllowed({}, "a@anything.org")).toBe(true);
    expect(isEmailDomainAllowed(cfg("", "  "), "a@anything.org")).toBe(true);
  });

  it("tolerates sloppy configuration: capitals, a leading @, spaces and empty entries", () => {
    const sloppy = cfg(" @UTG.edu.GM ", "", "  ");
    expect(isEmailDomainAllowed(sloppy, "a@utg.edu.gm")).toBe(true);
    expect(isEmailDomainAllowed(sloppy, "a@gmail.com")).toBe(false);
  });

  it("several allowed domains are each matched exactly", () => {
    const two = cfg("utg.edu.gm", "students.utg.edu.gm");
    expect(isEmailDomainAllowed(two, "a@STUDENTS.utg.edu.gm")).toBe(true);
    expect(isEmailDomainAllowed(two, "a@staff.utg.edu.gm")).toBe(false);
  });

  it("rejects look-alike characters that lower-casing would turn into plain letters (Kelvin sign, dotted capital I)", () => {
    const kings = { ALLOWED_EMAIL_DOMAINS: ["kings.example"] };
    expect(isEmailDomainAllowed(kings, "a@KINGS.example")).toBe(true);        // ordinary capitals are fine
    expect(isEmailDomainAllowed(kings, "a@\u212Aings.example")).toBe(false);   // U+212A KELVIN SIGN lower-cases to "k"
    expect(isEmailDomainAllowed({ ALLOWED_EMAIL_DOMAINS: ["utg.edu.gm"] }, "a@utg.edu.gm\u0130")).toBe(false);
  });

  it("emailDomain takes what follows the LAST @, lower-cased", () => {
    expect(emailDomain("A@B@UTG.edu.gm")).toBe("utg.edu.gm");
    expect(emailDomain("no-at-sign")).toBe("");
  });

  it("assert throws different statuses for register (400) and login (403), same code", () => {
    expect(() => assertEmailDomainAllowed(cfg("utg.edu.gm"), "a@gmail.com")).toThrowError(expect.objectContaining({ status: 400, code: "EMAIL_DOMAIN_NOT_ALLOWED", message: "Registration is limited to these email domains: utg.edu.gm." }));
    expect(() => assertEmailDomainAllowed(cfg("utg.edu.gm"), "a@gmail.com", "login")).toThrowError(expect.objectContaining({ status: 403, code: "EMAIL_DOMAIN_NOT_ALLOWED" }));
    expect(() => assertEmailDomainAllowed(cfg("utg.edu.gm"), "a@UTG.edu.gm")).not.toThrow();
  });
});

describe("registration", () => {
  beforeEach(world);

  it("accepts an @utg.edu.gm address", async () => {
    const email = uniqueEmail("ok").replace("example.test", "utg.edu.gm");
    const res = await policyApp().post("/api/auth/register").send(reg(email));
    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({ email, role: "STUDENT", emailVerified: false });
    await notifications.idle();
    expect(memoryMailer.outbox.map((m) => m.to)).toEqual([email]);
  });

  it("refuses a non-UTG domain: nothing is stored, no email is sent", async () => {
    const before = await prisma.user.count();
    const res = await policyApp().post("/api/auth/register").send(reg("someone@gmail.com"));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "EMAIL_DOMAIN_NOT_ALLOWED", message: "Registration is limited to these email domains: utg.edu.gm." });
    expect(await prisma.user.count()).toBe(before);
    expect(await prisma.emailVerificationToken.count()).toBe(0);
    await notifications.idle();
    expect(memoryMailer.outbox).toHaveLength(0);
  });

  it.each(["Student1@UTG.EDU.GM", "student2@Utg.Edu.Gm", "STUDENT3@utg.edu.gm"])("accepts the case variation %s and stores it lower-cased", async (email) => {
    const res = await policyApp().post("/api/auth/register").send(reg(email));
    expect(res.status).toBe(201);
    expect((await prisma.user.findUnique({ where: { email: email.toLowerCase() } })).email).toBe(email.toLowerCase());
  });

  it.each([
    "a@mail.utg.edu.gm", "a@xutg.edu.gm", "a@utg.edu.gm.evil.com", "a@utg.edu.gmx", "a@utg-edu.gm",
    "utg.edu.gm@gmail.com", "a@utg.edu.gm@evil.com", "a@utg.edu.gm.",
  ])("refuses the look-alike address %s", async (email) => {
    const before = await prisma.user.count();
    const res = await policyApp().post("/api/auth/register").send(reg(email));
    expect(res.status).toBe(400);
    expect(["EMAIL_DOMAIN_NOT_ALLOWED", "VALIDATION_ERROR"]).toContain(res.body.error.code);
    expect(await prisma.user.count()).toBe(before);
  });

  it("with no domains configured, any valid address can still register (configuration decides, not code)", async () => {
    expect((await openApp().post("/api/auth/register").send(reg("someone@gmail.com"))).status).toBe(201);
  });
});

describe("login", () => {
  let w;
  beforeEach(async () => { w = await world(); }); // world() accounts use @example.test: "existing non-UTG accounts"

  it("an existing non-UTG account cannot log in, even with the CORRECT password: no cookie, no session", async () => {
    const res = await login(policyApp(), w.student.email);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("EMAIL_DOMAIN_NOT_ALLOWED");
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toMatch(/csrfToken/);
    expect(await prisma.session.count()).toBe(0);
  });

  it("staff and administrators with non-UTG addresses are blocked too", async () => {
    for (const u of [w.registry, w.admin]) expect((await login(policyApp(), u.email)).status).toBe(403);
  });

  it("the refusal is audited as a failed login with the reason, linked to the account", async () => {
    await login(policyApp(), w.student.email);
    const log = await prisma.auditLog.findFirst({ where: { action: "AUTH_LOGIN_FAILED" } });
    expect(log).toMatchObject({ actorId: w.student.id, entityType: "User" });
    expect(log.metadata).toMatchObject({ reason: "email_domain_not_allowed" });
    expect(JSON.stringify(log)).not.toContain(PASSWORD);
    expect(await prisma.auditLog.count({ where: { action: "AUTH_LOGIN_SUCCESS" } })).toBe(0);
  });

  it("the answer is identical whether or not the non-UTG account exists (no way to discover registered emails)", async () => {
    const existing = await login(policyApp(), w.student.email);
    const unknown = await login(policyApp(), "nobody-at-all@example.test");
    expect(unknown.status).toBe(existing.status);
    expect(unknown.body).toEqual(existing.body);
  });

  it("the same account CAN log in when the policy is switched off by configuration (nothing is deleted or changed)", async () => {
    expect((await login(openApp(), w.student.email)).status).toBe(200);
    expect(await prisma.user.count({ where: { email: w.student.email } })).toBe(1);
  });

  it("an existing UTG account logs in normally: HttpOnly cookie, CSRF token, session row, success audit", async () => {
    const u = await createUser({ email: "fatou@utg.edu.gm", name: "Fatou UTG" });
    const res = await login(policyApp(), u.email);
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ id: u.id, email: "fatou@utg.edu.gm" });
    expect(res.body.data.csrfToken).toBeTruthy();
    expect(res.headers["set-cookie"][0]).toMatch(/HttpOnly/i);
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "AUTH_LOGIN_SUCCESS", actorId: u.id } })).toBe(1);
  });

  it.each(["FATOU@UTG.EDU.GM", "Fatou@Utg.Edu.Gm", "  fatou@UTG.edu.gm  "])("a valid UTG address typed as %s still logs in (the stored email is lower-case)", async (typed) => {
    await createUser({ email: "fatou@utg.edu.gm" });
    const res = await login(policyApp(), typed);
    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe("fatou@utg.edu.gm");
  });

  it("existing accounts whose domain only LOOKS like UTG cannot log in", async () => {
    for (const email of ["x@utg.edu.gm.evil.com", "x@mail.utg.edu.gm", "x@xutg.edu.gm", "utg.edu.gm@gmail.com"]) {
      const u = await createUser({ email });
      const res = await login(policyApp(), u.email);
      expect(res.status, email).toBe(403);
      expect(res.body.error.code).toBe("EMAIL_DOMAIN_NOT_ALLOWED");
    }
    expect(await prisma.session.count()).toBe(0);
  });

  describe("everything else about login still works under the policy", () => {
    it("wrong password: the same generic 401 for real and unknown UTG addresses", async () => {
      const u = await createUser({ email: "real@utg.edu.gm" });
      const wrong = await login(policyApp(), u.email, "Wrong-password-1");
      const unknown = await login(policyApp(), "ghost@utg.edu.gm", "Wrong-password-1");
      expect(wrong.status).toBe(401);
      expect(wrong.body).toEqual(unknown.body);
      expect(wrong.body.error.code).toBe("INVALID_CREDENTIALS");
      expect(wrong.headers["set-cookie"]).toBeUndefined();
    });

    it("unverified email is still refused (verification stays required)", async () => {
      const u = await createUser({ email: "new@utg.edu.gm", verified: false });
      const res = await login(policyApp(), u.email);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("EMAIL_NOT_VERIFIED");
    });

    it("a disabled UTG account is still refused", async () => {
      const u = await createUser({ email: "off@utg.edu.gm", isActive: false });
      const res = await login(policyApp(), u.email);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("ACCOUNT_DISABLED");
    });

    it("a full session still works: /me, CSRF-protected writes, logout", async () => {
      const u = await createUser({ email: "full@utg.edu.gm" });
      const agent = supertest.agent(createApp(POLICY));
      const l = await agent.post("/api/auth/login").send({ email: u.email, password: PASSWORD });
      const csrf = l.body.data.csrfToken;
      expect((await agent.get("/api/auth/me")).body.data.user.email).toBe("full@utg.edu.gm");
      expect((await agent.post("/api/auth/logout").send({})).status).toBe(403);            // no CSRF token -> refused
      expect((await agent.post("/api/auth/logout").set("X-CSRF-Token", csrf).send({})).status).toBe(200);
      expect((await agent.get("/api/auth/me")).status).toBe(401);
    });

    it("the login rate limit still applies to refused domains", async () => {
      const limited = supertest(createApp({ ...POLICY, LOGIN_RATE_MAX: 2 }));
      for (let i = 0; i < 2; i++) expect((await login(limited, w.student.email)).status).toBe(403);
      expect((await login(limited, w.student.email)).status).toBe(429);
    });
  });
});
