import { describe, it, expect, beforeEach, vi } from "vitest";
import supertest from "supertest";
import { world, loginAs, defaultApp, prisma } from "./helpers.js";

let w;
beforeEach(async () => { w = await world(); });
const anon = () => supertest(defaultApp());

describe("centralized error handling", () => {
  it("unknown endpoints return a JSON 404", async () => {
    const res = await anon().get("/api/nope");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });
  it("malformed JSON is a 400, not a crash", async () => {
    const res = await anon().post("/api/auth/login").set("Content-Type", "application/json").send("{bad json");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_JSON");
  });
  it("oversized bodies are refused with 413", async () => {
    const res = await anon().post("/api/auth/login").send({ email: "a@b.co", password: "x".repeat(200_000) });
    expect(res.status).toBe(413);
  });
  it("validation errors list the offending fields", async () => {
    const res = await anon().post("/api/auth/register").send({ name: "A", email: "bad", password: "x", confirmPassword: "y" });
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d) => d.field)).toEqual(expect.arrayContaining(["name", "email", "password"]));
  });
  it("unexpected failures return a generic 500 and never leak database or server details", async () => {
    const c = await loginAs(w.student);
    const spy = vi.spyOn(prisma.serviceRequest, "count").mockRejectedValue(new Error("connection to server at 10.0.0.5 failed: password authentication for user ssrmis_prod"));
    const res = await c.get("/api/requests/my");
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: "INTERNAL_ERROR", message: expect.any(String) } });
    expect(JSON.stringify(res.body)).not.toMatch(/10\.0\.0\.5|password|ssrmis_prod|prisma|stack/i);
  });
  it("health check reports ok, and 503 (without details) if the database is unreachable", async () => {
    expect((await anon().get("/api/health")).body).toEqual({ status: "ok" });
    const spy = vi.spyOn(prisma, "$queryRaw").mockRejectedValue(new Error("db down secret"));
    const res = await anon().get("/api/health");
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain("secret");
  });
  it("SQL-injection style input is treated as plain text", async () => {
    const c = await loginAs(w.student);
    const evil = "'; DROP TABLE \"User\"; --";
    expect((await c.get(`/api/requests/my?q=${encodeURIComponent(evil)}`)).status).toBe(200);
    expect((await anon().post("/api/auth/login").send({ email: "a@b.co' OR '1'='1", password: evil })).status).toBe(400);
    expect(await prisma.user.count()).toBe(6);
  });
  it("sensitive values never appear in responses or error bodies", async () => {
    const c = await loginAs(w.registry);
    const all = JSON.stringify([(await c.get("/api/auth/me")).body, (await c.get("/api/staff/requests")).body]);
    expect(all).not.toMatch(/passwordHash|argon2|tokenHash|DATABASE_URL|SMTP_PASS|S3_SECRET/);
  });
});
