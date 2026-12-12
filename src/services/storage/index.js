// PRIVATE FILE STORAGE ABSTRACTION. Files are never placed in a public folder.
//   s3     : any S3-compatible private bucket (Cloudflare R2, AWS S3, Backblaze B2, MinIO...)
//   local  : a private directory on the server's disk (development only)
//   memory : tests
// Downloads always pass an authorization check first. With s3 we then hand the browser a
// signed URL that expires in about a minute; with local/memory we stream the file ourselves.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9/_.-]*$/;
const assertKey = (key) => {
  if (!KEY_PATTERN.test(key) || key.includes("..") || key.includes("//")) throw new Error("Unsafe storage key");
};

export const memoryStorage = {
  driver: "memory",
  objects: new Map(),
  async put(key, buffer, contentType) { assertKey(key); this.objects.set(key, { buffer, contentType }); },
  async remove(key) { this.objects.delete(key); },
  async open(key) { const o = this.objects.get(key); return o ? Readable.from(o.buffer) : null; },
  async signedDownloadUrl() { return null; },
  reset() { this.objects.clear(); },
};

function localStorageDriver(cfg) {
  const base = path.resolve(cfg.STORAGE_LOCAL_DIR);
  const resolveSafe = (key) => {
    assertKey(key);
    const full = path.resolve(base, key);
    if (!full.startsWith(base + path.sep)) throw new Error("Unsafe storage key");
    return full;
  };
  return {
    driver: "local",
    async put(key, buffer) {
      const full = resolveSafe(key);
      await fsp.mkdir(path.dirname(full), { recursive: true });
      await fsp.writeFile(full, buffer, { flag: "wx", mode: 0o600 });
    },
    async remove(key) { await fsp.rm(resolveSafe(key), { force: true }); },
    async open(key) {
      const full = resolveSafe(key);
      try { await fsp.access(full); } catch { return null; }
      return fs.createReadStream(full);
    },
    async signedDownloadUrl() { return null; },
  };
}

function s3Driver(cfg) {
  const client = new S3Client({
    region: cfg.S3_REGION,
    endpoint: cfg.S3_ENDPOINT || undefined,
    forcePathStyle: cfg.S3_FORCE_PATH_STYLE,
    credentials: { accessKeyId: cfg.S3_ACCESS_KEY_ID, secretAccessKey: cfg.S3_SECRET_ACCESS_KEY },
  });
  return {
    driver: "s3",
    async put(key, buffer, contentType) {
      assertKey(key);
      await client.send(new PutObjectCommand({ Bucket: cfg.S3_BUCKET, Key: key, Body: buffer, ContentType: contentType }));
    },
    async remove(key) { assertKey(key); await client.send(new DeleteObjectCommand({ Bucket: cfg.S3_BUCKET, Key: key })); },
    async open() { return null; },
    async signedDownloadUrl(key, { filename, contentType }) {
      assertKey(key);
      const safeName = filename.replace(/["\\\r\n]/g, "_");
      return getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: cfg.S3_BUCKET,
          Key: key,
          ResponseContentType: contentType,
          ResponseContentDisposition: `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        }),
        { expiresIn: cfg.SIGNED_URL_TTL_SECONDS },
      );
    },
  };
}

const cache = new Map();
export function getStorage(cfg) {
  if (cfg.STORAGE_DRIVER === "memory") return memoryStorage;
  const key = `${cfg.STORAGE_DRIVER}:${cfg.STORAGE_LOCAL_DIR}:${cfg.S3_BUCKET}`;
  if (!cache.has(key)) cache.set(key, cfg.STORAGE_DRIVER === "s3" ? s3Driver(cfg) : localStorageDriver(cfg));
  return cache.get(key);
}
