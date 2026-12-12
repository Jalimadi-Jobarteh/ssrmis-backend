import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import { prisma } from "../config/db.js";
import { logger } from "../config/logger.js";
import { AppError, badRequest, conflict, notFound } from "../utils/AppError.js";
import { getStorage } from "./storage/index.js";
import { requestScope } from "./requestAccess.js";
import { isFinal } from "../config/lifecycle.js";
import { MAX_DOCUMENTS_PER_REQUEST, documentDto } from "./serializers.js";
import * as audit from "./auditService.js";

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
const ALLOWED = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };

// The browser-supplied file name is untrusted: strip folders, control and special characters.
function cleanName(original, ext) {
  let name = path.basename(String(original ?? "").replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").trim().slice(0, 120);
  const base = name.replace(/\.[^.]*$/, "") || "document";
  return `${base}.${ext}`;
}

// Checks the REAL content of the file ("magic bytes"), not just the name or the type the browser claims.
export async function inspectUpload(file) {
  if (!file?.buffer?.length) throw badRequest("The uploaded file is empty.", "EMPTY_FILE");
  if (file.size > MAX_UPLOAD_BYTES) throw new AppError(413, "FILE_TOO_LARGE", "File is bigger than 2 MB.");
  const detected = await fileTypeFromBuffer(file.buffer);
  if (!detected || !ALLOWED[detected.mime]) throw new AppError(415, "UNSUPPORTED_FILE_TYPE", "Only PDF, JPG or PNG files are allowed.");
  if (detected.mime !== file.mimetype) throw new AppError(415, "FILE_TYPE_MISMATCH", "The file content does not match its type. Only genuine PDF, JPG or PNG files are allowed.");
  const ext = ALLOWED[detected.mime];
  return { mime: detected.mime, ext, size: file.size, originalName: cleanName(file.originalname, ext) };
}

// Step 1 of saving a document: validate and put the bytes in private storage under a random key.
// (The user's file name is NEVER part of the storage key, so nothing they type can alter the path.)
export async function stageUpload(cfg, file) {
  const info = await inspectUpload(file);
  const key = `documents/${randomUUID()}.${info.ext}`;
  await getStorage(cfg).put(key, file.buffer, info.mime);
  return { ...info, key };
}

// If the database part fails after the file was stored, remove the orphan file.
export async function discardUpload(cfg, staged) {
  if (!staged) return;
  try { await getStorage(cfg).remove(staged.key); } catch (err) { logger.error({ errName: err?.name }, "could not remove orphaned upload"); }
}

export const documentRow = (staged, requestId, uploadedById) => ({
  requestId, uploadedById, originalName: staged.originalName, storageKey: staged.key, mimeType: staged.mime, sizeBytes: staged.size,
});

export async function uploadToRequest(cfg, student, requestId, file, ctx) {
  const request = await prisma.serviceRequest.findFirst({ where: { id: requestId, ...requestScope(student) }, include: { _count: { select: { documents: true } } } });
  if (!request) throw notFound("Request not found.");
  if (isFinal(request.status)) throw conflict("This request is closed, so documents can no longer be added.", "REQUEST_CLOSED");
  if (request._count.documents >= MAX_DOCUMENTS_PER_REQUEST) throw conflict(`A request can have at most ${MAX_DOCUMENTS_PER_REQUEST} documents.`, "TOO_MANY_DOCUMENTS");
  const staged = await stageUpload(cfg, file);
  try {
    return await prisma.$transaction(async (tx) => {
      const doc = await tx.document.create({ data: documentRow(staged, requestId, student.id) });
      await audit.record(tx, { actorId: student.id, action: audit.AUDIT.DOCUMENT_UPLOADED, entityType: "ServiceRequest", entityId: requestId, ip: ctx.ip, metadata: { documentId: doc.id, mimeType: doc.mimeType, sizeBytes: doc.sizeBytes } });
      return documentDto(doc);
    });
  } catch (err) {
    await discardUpload(cfg, staged);
    throw err;
  }
}

// Returns either { url } (a short-lived signed link) or { stream, doc } for us to send.
export async function prepareDownload(cfg, user, requestId, docId, ctx) {
  const doc = await prisma.document.findFirst({ where: { id: docId, requestId, request: requestScope(user) } });
  if (!doc) throw notFound("Document not found.");
  await audit.record(prisma, { actorId: user.id, action: audit.AUDIT.DOCUMENT_DOWNLOADED, entityType: "ServiceRequest", entityId: requestId, ip: ctx.ip, metadata: { documentId: doc.id } });
  const storage = getStorage(cfg);
  const url = await storage.signedDownloadUrl(doc.storageKey, { filename: doc.originalName, contentType: doc.mimeType });
  if (url) return { url };
  const stream = await storage.open(doc.storageKey);
  if (!stream) throw notFound("The stored file could not be found.");
  return { stream, doc };
}
