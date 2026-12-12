// Each security layer is tested ON ITS OWN, so a bug in one layer cannot hide behind another layer.
import { describe, it, expect } from "vitest";
import { PERMISSIONS, can } from "../src/config/permissions.js";
import { TRANSITIONS, STATUSES, FINAL_STATUSES, assertTransition, allowedTransitions } from "../src/config/lifecycle.js";
import { originGuard } from "../src/middleware/originGuard.js";
import { requestScope } from "../src/services/requestAccess.js";
import { assertEmailDomainAllowed } from "../src/services/authService.js";
import { formatReference } from "../src/utils/reference.js";
import { safeEqual } from "../src/utils/crypto.js";

describe("RBAC permission table (the exact, explicit matrix)", () => {
  it("has exactly these permissions per role: any change must be a deliberate edit of this test", () => {
    expect(PERMISSIONS.STUDENT).toEqual(["request:submit", "request:read:own", "request:comment:own", "document:upload:own", "document:download:own"]);
    expect(PERMISSIONS.STAFF).toEqual(["request:read:department", "request:process", "request:comment:department", "document:download:department"]);
    expect(PERMISSIONS.ADMIN).toEqual(["request:monitor", "request:reopen", "admin:dashboard", "admin:users", "admin:departments", "admin:services", "admin:audit"]);
  });
  it("administrators hold NO processing permissions", () => {
    for (const p of ["request:process", "request:comment:department", "request:comment:own", "request:submit", "document:download:department", "document:upload:own"]) {
      expect(can({ role: "ADMIN" }, p), p).toBe(false);
    }
  });
  it("only administrators can reopen; students and staff have no admin permissions", () => {
    expect(can({ role: "ADMIN" }, "request:reopen")).toBe(true);
    for (const role of ["STUDENT", "STAFF"]) for (const p of PERMISSIONS.ADMIN) expect(can({ role }, p), `${role} ${p}`).toBe(false);
  });
  it("unknown roles and missing users have nothing", () => {
    expect(can({ role: "HACKER" }, "request:submit")).toBe(false);
    expect(can(undefined, "request:submit")).toBe(false);
  });
});

describe("request lifecycle table", () => {
  it("allows exactly the five approved transitions", () => {
    const pairs = Object.entries(TRANSITIONS).flatMap(([from, tos]) => tos.map((to) => `${from}->${to}`)).sort();
    expect(pairs).toEqual(["IN_PROGRESS->APPROVED", "IN_PROGRESS->MORE_INFO_NEEDED", "IN_PROGRESS->REJECTED", "MORE_INFO_NEEDED->IN_PROGRESS", "SUBMITTED->IN_PROGRESS"]);
  });
  it("final statuses have no way out; every other pair is refused", () => {
    for (const f of FINAL_STATUSES) expect(allowedTransitions(f)).toEqual([]);
    for (const from of STATUSES) for (const to of STATUSES) {
      const legal = TRANSITIONS[from].includes(to);
      if (legal) expect(() => assertTransition(from, to)).not.toThrow();
      else expect(() => assertTransition(from, to), `${from}->${to}`).toThrow(/cannot be moved/);
    }
  });
});

describe("originGuard middleware on its own", () => {
  const run = (method, origin, allowed = ["https://site.example"]) => {
    let result = "pending";
    originGuard({ method, get: () => origin, app: { locals: { config: { ALLOWED_ORIGINS: allowed } } } }, {}, (err) => { result = err ? err.code : "ok"; });
    return result;
  };
  it("blocks unsafe methods from foreign origins", () => {
    for (const m of ["POST", "PATCH", "PUT", "DELETE"]) expect(run(m, "https://evil.example"), m).toBe("BAD_ORIGIN");
    expect(run("POST", "http://site.example")).toBe("BAD_ORIGIN");
    expect(run("POST", "null")).toBe("BAD_ORIGIN");
  });
  it("allows the real site, safe methods and clients without an Origin header", () => {
    expect(run("POST", "https://site.example")).toBe("ok");
    expect(run("GET", "https://evil.example")).toBe("ok");
    expect(run("POST", undefined)).toBe("ok");
  });
});

describe("object-level access scope", () => {
  it("students are scoped to themselves, staff to their department, everyone else is refused", () => {
    expect(requestScope({ role: "STUDENT", id: "u1" })).toEqual({ studentId: "u1" });
    expect(requestScope({ role: "STAFF", id: "s1", departmentId: 7 })).toEqual({ departmentId: 7 });
    expect(() => requestScope({ role: "ADMIN", id: "a1" })).toThrow();
    expect(() => requestScope({ role: "STAFF", id: "s2", departmentId: null })).toThrow();
  });
});

describe("small helpers", () => {
  it("email domain policy: empty = open; otherwise exact, case-insensitive match", () => {
    expect(() => assertEmailDomainAllowed({ ALLOWED_EMAIL_DOMAINS: [] }, "a@anything.com")).not.toThrow();
    const cfg = { ALLOWED_EMAIL_DOMAINS: ["UTG.edu.gm", "@students.utg.edu.gm"] };
    expect(() => assertEmailDomainAllowed(cfg, "a@utg.edu.gm")).not.toThrow();
    expect(() => assertEmailDomainAllowed(cfg, "a@students.utg.edu.gm")).not.toThrow();
    expect(() => assertEmailDomainAllowed(cfg, "a@mail.utg.edu.gm")).toThrow();
    expect(() => assertEmailDomainAllowed(cfg, "a@utg.edu.gm.evil.com")).toThrow();
  });
  it("request references are zero-padded", () => { expect(formatReference(12)).toBe("SSR-000012"); });
  it("safeEqual compares secrets safely", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", undefined)).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });
});
