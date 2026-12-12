// Verifies the production setup: Browser -> Vercel (rewrite /api/*) -> Render (Express).
// We cannot run Vercel itself here, so we reproduce what it does to the request: HTTPS terminated
// upstream (X-Forwarded-Proto), a chain of X-Forwarded-For addresses, and the page's Origin header.
import { describe, it, expect, beforeEach } from "vitest";
import supertest from "supertest";
import { loadConfig } from "../src/config/env.js";
import { world, createApp, PASSWORD, prisma, defaultApp } from "./helpers.js";

const SITE = "https://ssrmis.vercel.app";
const prodEnv = {
  NODE_ENV: "production",
  DATABASE_URL: process.env.DATABASE_URL,
  FRONTEND_URL: SITE,
  ALLOWED_EMAIL_DOMAINS: "utg.edu.gm",
  MAIL_DRIVER: "smtp",
  SMTP_HOST: "smtp.example.com",
  STORAGE_DRIVER: "s3",
  S3_BUCKET: "b",
  S3_ACCESS_KEY_ID: "k",
  S3_SECRET_ACCESS_KEY: "s",
};
// Real production config, with only the mail/storage drivers and rate limits swapped for test doubles.
const prodCfg = (over = {}) => ({
  ...loadConfig(prodEnv),
  MAIL_DRIVER: "memory",
  STORAGE_DRIVER: "memory",
  API_RATE_MAX: 100000,
  AUTH_RATE_MAX: 100000,
  LOGIN_RATE_MAX: 100000,
  ...over,
});
const prodApp = (over) => supertest(createApp(prodCfg(over)));

const proxied = (req, { ip = "203.0.113.7", origin = SITE } = {}) =>
  req
    .set("X-Forwarded-Proto", "https")
    .set("X-Forwarded-For", `${ip}, 76.76.21.21`)
    .set("Origin", origin);

describe("production configuration is derived safely", () => {
  it("defaults to Secure cookies and 2 trusted proxies in production", () => {
    const c = loadConfig(prodEnv);
    expect(c.COOKIE_SECURE).toBe(true);
    expect(c.TRUST_PROXY).toBe(2);
    expect(c.ALLOWED_ORIGINS).toEqual([SITE]);
  });
  it.each([
    ["insecure cookies", { COOKIE_SECURE: "false" }, /COOKIE_SECURE/],
    [
      "http frontend",
      { FRONTEND_URL: "http://ssrmis.vercel.app" },
      /FRONTEND_URL/,
    ],
    ["local disk storage", { STORAGE_DRIVER: "local" }, /STORAGE_DRIVER/],
    [
      "console mail with verification on",
      { MAIL_DRIVER: "console" },
      /MAIL_DRIVER/,
    ],
    ["s3 without credentials", { S3_ACCESS_KEY_ID: "" }, /S3_ACCESS_KEY_ID/],
  ])("refuses to start with %s", (_n, over, pattern) => {
    expect(() => loadConfig({ ...prodEnv, ...over })).toThrow(pattern);
  });
  it("refuses to start without a database URL", () => {
    expect(() => loadConfig({ ...prodEnv, DATABASE_URL: "" })).toThrow(
      /DATABASE_URL/,
    );
  });
});

describe("authentication through the proxy", () => {
  let w;
  beforeEach(async () => {
    w = await world({ emailDomain: "utg.edu.gm" });
  });

  const login = (app, email = w.student.email, opts) =>
    proxied(app.post("/api/auth/login"), opts).send({
      email,
      password: PASSWORD,
    });

  it("issues a __Host- prefixed, HttpOnly, Secure, SameSite=Lax cookie with no Domain", async () => {
    const res = await login(prodApp());
    expect(res.status).toBe(200);
    const cookie = res.headers["set-cookie"][0];
    expect(cookie).toMatch(/^__Host-ssrmis_sid=[\w-]{40,}/);
    expect(cookie).toMatch(/; Path=\//);
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; Secure/);
    expect(cookie).toMatch(/; SameSite=Lax/);
    expect(cookie).toMatch(/Max-Age=43200/); // 12h absolute lifetime
    expect(cookie).not.toMatch(/Domain=/i); // required by the __Host- prefix and keeps it first-party
    expect(JSON.stringify(res.body)).not.toContain(
      cookie.split(";")[0].split("=")[1],
    );
  });

  it("restores the session on 'refresh' using only the cookie", async () => {
    const app = prodApp();
    const cookie = (await login(app)).headers["set-cookie"][0].split(";")[0];
    const me = await proxied(app.get("/api/auth/me")).set("Cookie", cookie);
    expect(me.status).toBe(200);
    expect(me.body.data.user.email).toBe(w.student.email);
    expect(me.body.data.csrfToken).toBeTruthy();
  });

  it("does not accept the development cookie name in production", async () => {
    const app = prodApp();
    const raw = (await login(app)).headers["set-cookie"][0]
      .split(";")[0]
      .split("=")[1];
    const res = await proxied(app.get("/api/auth/me")).set(
      "Cookie",
      `ssrmis_sid=${raw}`,
    );
    expect(res.status).toBe(401);
  });

  it("CSRF: a state-changing request needs the token that matches the session", async () => {
    const app = prodApp();
    const l = await login(app);
    const cookie = l.headers["set-cookie"][0].split(";")[0];
    const body = {
      serviceId: w.services["ICT support"].id,
      details: "Cannot open the portal.",
    };
    const post = () => proxied(app.post("/api/requests")).set("Cookie", cookie);

    const none = await post().send(body);
    expect(none.status).toBe(403);
    expect(none.body.error.code).toBe("CSRF_FAILED");
    expect(
      (await post().set("X-CSRF-Token", "wrong-token").send(body)).status,
    ).toBe(403);
    expect(
      (await post().set("X-CSRF-Token", l.body.data.csrfToken).send(body))
        .status,
    ).toBe(201);
    // another user's token does not work for this session
    const other = await login(app, w.student2.email);
    expect(
      (await post().set("X-CSRF-Token", other.body.data.csrfToken).send(body))
        .status,
    ).toBe(403);
  });

  it("Origin check: cross-site POSTs are rejected, the real site and non-browser clients are accepted", async () => {
    const app = prodApp();
    const evil = await login(app, w.student.email, {
      origin: "https://evil.example",
    });
    expect(evil.status).toBe(403);
    expect(evil.body.error.code).toBe("BAD_ORIGIN");
    expect(
      (
        await login(app, w.student.email, {
          origin: "http://ssrmis.vercel.app",
        })
      ).status,
    ).toBe(403); // wrong scheme
    expect((await login(app, w.student.email, { origin: SITE })).status).toBe(
      200,
    );
    const noOrigin = await app
      .post("/api/auth/login")
      .set("X-Forwarded-Proto", "https")
      .send({ email: w.student.email, password: PASSWORD });
    expect(noOrigin.status).toBe(200);
  });

  it("logout clears the cookie with matching attributes and kills the session server-side", async () => {
    const app = prodApp();
    const l = await login(app);
    const cookie = l.headers["set-cookie"][0].split(";")[0];
    const out = await proxied(app.post("/api/auth/logout"))
      .set("Cookie", cookie)
      .set("X-CSRF-Token", l.body.data.csrfToken)
      .send({});
    expect(out.status).toBe(200);
    const cleared = out.headers["set-cookie"][0];
    expect(cleared).toMatch(/^__Host-ssrmis_sid=;/);
    // A browser only deletes a __Host- cookie if the clearing header is Secure and Path=/
    expect(cleared).toMatch(/Path=\//);
    expect(cleared).toMatch(/Secure/);
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(await prisma.session.count()).toBe(0);
    expect(
      (await proxied(app.get("/api/auth/me")).set("Cookie", cookie)).status,
    ).toBe(401);
  });

  it("an expired session clears the cookie on the 401 so the browser stops sending it", async () => {
    const app = prodApp();
    const cookie = (await login(app)).headers["set-cookie"][0].split(";")[0];
    await prisma.session.updateMany({
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await proxied(app.get("/api/auth/me")).set("Cookie", cookie);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("SESSION_EXPIRED");
    expect(res.headers["set-cookie"][0]).toMatch(/^__Host-ssrmis_sid=;/);
  });

  it("full journey: login -> refresh -> act -> logout -> refresh", async () => {
    const app = prodApp();
    const l = await login(app, w.registry.email);
    const cookie = l.headers["set-cookie"][0].split(";")[0];
    const csrf = l.body.data.csrfToken;
    expect(
      (await proxied(app.get("/api/auth/me")).set("Cookie", cookie)).body.data
        .user.role,
    ).toBe("STAFF");
    expect(
      (await proxied(app.get("/api/staff/requests")).set("Cookie", cookie))
        .status,
    ).toBe(200);
    await proxied(app.post("/api/auth/logout"))
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrf)
      .send({});
    expect(
      (await proxied(app.get("/api/staff/requests")).set("Cookie", cookie))
        .status,
    ).toBe(401);
  });
});

describe("client IP detection behind two proxies", () => {
  let w;
  beforeEach(async () => {
    w = await world({ emailDomain: "utg.edu.gm" });
  });

  it("records the REAL visitor IP (not the proxy's) in the audit log", async () => {
    await proxied(prodApp().post("/api/auth/login"), {
      ip: "198.51.100.23",
    }).send({ email: w.student.email, password: PASSWORD });
    const log = await prisma.auditLog.findFirst({
      where: { action: "AUTH_LOGIN_SUCCESS" },
    });
    expect(log.ip).toBe("198.51.100.23");
  });

  it("rate-limits each visitor separately when TRUST_PROXY is correct", async () => {
    const app = prodApp({ LOGIN_RATE_MAX: 2 });
    const bad = (ip) =>
      proxied(app.post("/api/auth/login"), { ip }).send({
        email: w.student.email,
        password: "Wrong-password-1",
      });
    expect((await bad("1.1.1.1")).status).toBe(401);
    expect((await bad("1.1.1.1")).status).toBe(401);
    expect((await bad("1.1.1.1")).status).toBe(429);
    expect((await bad("2.2.2.2")).status).toBe(401); // a different visitor is not affected
  });

  it("demonstrates why TRUST_PROXY matters: with 0, every visitor looks like the proxy and shares ONE limit", async () => {
    const app = prodApp({ LOGIN_RATE_MAX: 2, TRUST_PROXY: 0 });
    const bad = (ip) =>
      proxied(app.post("/api/auth/login"), { ip }).send({
        email: w.student.email,
        password: "Wrong-password-1",
      });
    await bad("1.1.1.1");
    await bad("1.1.1.1");
    expect((await bad("2.2.2.2")).status).toBe(429); // innocent visitor blocked: the misconfiguration to avoid
  });
});

describe("CORS and security headers", () => {
  it("answers preflight only for the allowed origin and allows credentials", async () => {
    const app = prodApp();
    const ok = await app
      .options("/api/auth/login")
      .set("Origin", SITE)
      .set("Access-Control-Request-Method", "POST");
    expect(ok.headers["access-control-allow-origin"]).toBe(SITE);
    expect(ok.headers["access-control-allow-credentials"]).toBe("true");
    const evil = await app
      .options("/api/auth/login")
      .set("Origin", "https://evil.example")
      .set("Access-Control-Request-Method", "POST");
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
  });
  it("sends Helmet headers and hides the framework", async () => {
    const res = await supertest(defaultApp()).get("/api/health");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["strict-transport-security"]).toBeTruthy();
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});
