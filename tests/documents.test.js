import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  world,
  loginAs,
  submitRequest,
  prisma,
  memoryStorage,
  PDF,
  PNG,
} from "./helpers.js";
import { loadConfig } from "../src/config/env.js";
import { getStorage } from "../src/services/storage/index.js";

let w, s, req;
const svc = () => w.services["Transcript request"].id;
beforeEach(async () => {
  w = await world();
  s = await loginAs(w.student);
  req = await submitRequest(s, svc(), "Need transcript with proof of payment.");
});
const up = (c, id, file) => c.upload(`/api/requests/${id}/documents`, {}, file);

describe("uploading", () => {
  it("stores a PDF in PRIVATE storage with a random key, and metadata in PostgreSQL", async () => {
    const res = await up(s, req.id, PDF);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      originalName: "receipt.pdf",
      mimeType: "application/pdf",
      sizeBytes: PDF.buffer.length,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/storageKey|documents\//); // internal key never leaves the server
    const row = await prisma.document.findFirst();
    expect(row).toMatchObject({
      requestId: req.id,
      uploadedById: w.student.id,
    });
    expect(row.storageKey).toMatch(/^documents\/[0-9a-f-]{36}\.pdf$/);
    expect(
      memoryStorage.objects.get(row.storageKey).buffer.equals(PDF.buffer),
    ).toBe(true);
    expect(
      await prisma.auditLog.count({ where: { action: "DOCUMENT_UPLOADED" } }),
    ).toBe(1);
  });

  it("can upload together with the request (single form submission)", async () => {
    const r = await submitRequest(
      s,
      svc(),
      "With attachment from the start.",
      PNG,
    );
    expect(r.documents).toHaveLength(1);
    expect(r.documents[0].mimeType).toBe("image/png");
    expect(await prisma.document.count({ where: { requestId: r.id } })).toBe(1);
  });

  it("rejects an executable renamed to .pdf (content check, not extension)", async () => {
    const exe = {
      buffer: Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200, 1)]),
      filename: "invoice.pdf",
      contentType: "application/pdf",
    };
    const res = await up(s, req.id, exe);
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe("UNSUPPORTED_FILE_TYPE");
    expect(memoryStorage.objects.size).toBe(0);
  });

  it("rejects plain text and HTML even when labelled as a PDF/PNG", async () => {
    for (const [content, type, name] of [
      ["hello world", "application/pdf", "a.pdf"],
      ["<html><script>alert(1)</script></html>", "image/png", "a.png"],
    ]) {
      const res = await up(s, req.id, {
        buffer: Buffer.from(content),
        filename: name,
        contentType: type,
      });
      expect(res.status, name).toBe(415);
    }
  });

  it("rejects a real PNG that is declared as a PDF (type mismatch)", async () => {
    const res = await up(s, req.id, {
      ...PNG,
      contentType: "application/pdf",
      filename: "x.pdf",
    });
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe("FILE_TYPE_MISMATCH");
  });

  it("rejects files over 2 MB with 413, and stores nothing", async () => {
    const big = {
      buffer: Buffer.concat([PDF.buffer, Buffer.alloc(2 * 1024 * 1024)]),
      filename: "big.pdf",
      contentType: "application/pdf",
    };
    const res = await up(s, req.id, big);
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("FILE_TOO_LARGE");
    expect(memoryStorage.objects.size).toBe(0);
  });

  it("accepts a file just under 2 MB", async () => {
    const ok = {
      buffer: Buffer.concat([
        PDF.buffer,
        Buffer.alloc(2 * 1024 * 1024 - PDF.buffer.length - 10),
      ]),
      filename: "ok.pdf",
      contentType: "application/pdf",
    };
    expect((await up(s, req.id, ok)).status).toBe(201);
  });

  it("rejects empty uploads, missing files and wrong field names", async () => {
    expect(
      (await up(s, req.id, { ...PDF, buffer: Buffer.alloc(0) })).status,
    ).toBe(400);
    expect(
      (await s.upload(`/api/requests/${req.id}/documents`, {})).status,
    ).toBe(400);
    const wrongField = await s.agent
      .post(`/api/requests/${req.id}/documents`)
      .set("X-CSRF-Token", s.csrf)
      .attach("file", PDF.buffer, {
        filename: "a.pdf",
        contentType: "application/pdf",
      });
    expect(wrongField.status).toBe(400);
  });

  it("neutralises path-traversal and odd characters in file names; they never influence the storage key", async () => {
    const res = await up(s, req.id, {
      ...PDF,
      filename: "../../etc/passwd<script>.pdf",
    });
    expect(res.status).toBe(201);
    expect(res.body.data.originalName).not.toMatch(/[/\\<>]/);
    const row = await prisma.document.findFirst();
    expect(row.storageKey).not.toMatch(/passwd|\.\./);
  });

  it("limits a request to 5 documents", async () => {
    for (let i = 0; i < 5; i++)
      expect((await up(s, req.id, PDF)).status).toBe(201);
    const sixth = await up(s, req.id, PDF);
    expect(sixth.status).toBe(409);
    expect(sixth.body.error.code).toBe("TOO_MANY_DOCUMENTS");
  });

  it("no uploads once a request is closed", async () => {
    const reg = await loginAs(w.registry);
    await reg.patch(`/api/staff/requests/${req.id}/status`, {
      status: "IN_PROGRESS",
    });
    await reg.patch(`/api/staff/requests/${req.id}/status`, {
      status: "APPROVED",
      note: "done",
    });
    expect((await up(s, req.id, PDF)).body.error.code).toBe("REQUEST_CLOSED");
  });

  it("staff and admins cannot upload", async () => {
    expect((await up(await loginAs(w.registry), req.id, PDF)).status).toBe(403);
    expect((await up(await loginAs(w.admin), req.id, PDF)).status).toBe(403);
  });

  it("another student cannot attach files to my request", async () => {
    expect((await up(await loginAs(w.student2), req.id, PDF)).status).toBe(404);
  });

  it("a failed upload requires authentication and CSRF before any file is processed", async () => {
    const supertest = (await import("supertest")).default;
    const { defaultApp } = await import("./helpers.js");
    const anon = await supertest(defaultApp())
      .post(`/api/requests/${req.id}/documents`)
      .attach("document", PDF.buffer, {
        filename: "a.pdf",
        contentType: "application/pdf",
      });
    expect(anon.status).toBe(401);
    const noCsrf = await s.agent
      .post(`/api/requests/${req.id}/documents`)
      .attach("document", PDF.buffer, {
        filename: "a.pdf",
        contentType: "application/pdf",
      });
    expect(noCsrf.status).toBe(403);
    expect(memoryStorage.objects.size).toBe(0);
  });
});

describe("downloading", () => {
  let docId;
  beforeEach(async () => {
    docId = (await up(s, req.id, PDF)).body.data.id;
  });
  const url = () => `/api/requests/${req.id}/documents/${docId}/download`;

  it("the owner can download the exact bytes, as an attachment, never cached or sniffed", async () => {
    const res = await s
      .get(url())
      .buffer(true)
      .parse((r, cb) => {
        const chunks = [];
        r.on("data", (c) => chunks.push(c));
        r.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.body.equals(PDF.buffer)).toBe(true);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toMatch(
      /^attachment; filename="receipt.pdf"/,
    );
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toMatch(/no-store/);
    expect(
      await prisma.auditLog.count({ where: { action: "DOCUMENT_DOWNLOADED" } }),
    ).toBe(1);
  });

  it("staff of the request's department can download; other departments cannot", async () => {
    expect((await (await loginAs(w.registry)).get(url())).status).toBe(200);
    expect((await (await loginAs(w.finance)).get(url())).status).toBe(404);
  });

  it("other students cannot download; administrators have no document access by default", async () => {
    expect((await (await loginAs(w.student2)).get(url())).status).toBe(404);
    expect((await (await loginAs(w.admin)).get(url())).status).toBe(403);
  });

  it("a document id cannot be used through a different request's URL", async () => {
    const other = await submitRequest(await loginAs(w.student2), svc());
    const sneaky = await (
      await loginAs(w.student2)
    ).get(`/api/requests/${other.id}/documents/${docId}/download`);
    expect(sneaky.status).toBe(404);
  });

  it("requires login and a valid uuid", async () => {
    expect(
      (await s.get(`/api/requests/${req.id}/documents/not-a-uuid/download`))
        .status,
    ).toBe(400);
  });
});

describe("storage drivers", () => {
  const base = loadConfig({
    DATABASE_URL: "x",
    STORAGE_DRIVER: "s3",
    S3_BUCKET: "ssrmis-private",
    S3_REGION: "auto",
    S3_ENDPOINT: "https://acct.r2.cloudflarestorage.com",
    S3_ACCESS_KEY_ID: "AKIATEST",
    S3_SECRET_ACCESS_KEY: "secretsecret",
    SIGNED_URL_TTL_SECONDS: "60",
  });

  it("S3 driver produces a short-lived signed URL that forces download (signing is local; no network used)", async () => {
    const url = new URL(
      await getStorage(base).signedDownloadUrl("documents/abc.pdf", {
        filename: 'we"ird.pdf',
        contentType: "application/pdf",
      }),
    );
    expect(url.hostname).toContain("ssrmis-private");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("60");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get("response-content-disposition")).toMatch(
      /^attachment;/,
    );
    expect(url.searchParams.get("response-content-disposition")).not.toContain(
      'we"ird',
    );
    expect(url.toString()).not.toContain("secretsecret");
  });

  it("downloads from an S3-backed deployment redirect to the signed URL after authorization", async () => {
    const { createApp } = await import("./helpers.js");
    const supertest = (await import("supertest")).default;
    // authorization + redirect logic with the s3 driver; the object itself is never fetched here
    const app = createApp({
      ...base,
      MAIL_DRIVER: "memory",
      STORAGE_DRIVER: "s3",
      API_RATE_MAX: 99999,
      AUTH_RATE_MAX: 99999,
      LOGIN_RATE_MAX: 99999,
      FRONTEND_URL: "http://localhost:5173",
    });
    const owner = await loginAs(w.student, app);
    const doc = await prisma.document.create({
      data: {
        requestId: req.id,
        uploadedById: w.student.id,
        originalName: "r.pdf",
        storageKey: "documents/abc.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10,
      },
    });
    const res = await owner
      .get(`/api/requests/${req.id}/documents/${doc.id}/download`)
      .redirects(0);
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/X-Amz-Signature=/);
    const stranger = await loginAs(w.student2, app);
    expect(
      (
        await stranger
          .get(`/api/requests/${req.id}/documents/${doc.id}/download`)
          .redirects(0)
      ).status,
    ).toBe(404); // no URL leaked
  });

  it("local driver writes private 0600 files inside its directory and refuses unsafe keys", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ssrmis-"));
    const local = getStorage({
      ...base,
      STORAGE_DRIVER: "local",
      STORAGE_LOCAL_DIR: dir,
    });
    await local.put("documents/a.pdf", Buffer.from("x"), "application/pdf");
    if (process.platform !== "win32") {
      const mode = fs.statSync(path.join(dir, "documents/a.pdf")).mode & 0o777;
      expect(mode).toBe(0o600);
    }
    for (const bad of [
      "../escape.pdf",
      "documents/../../x",
      "/etc/passwd",
      "a//b",
      "documents/a b.pdf",
    ]) {
      await expect(
        local.put(bad, Buffer.from("x"), "x"),
        bad,
      ).rejects.toThrow();
    }
    await expect(
      local.put("documents/a.pdf", Buffer.from("y"), "x"),
    ).rejects.toThrow(); // never overwrites
    fs.rmSync(dir, { recursive: true });
  });
});
