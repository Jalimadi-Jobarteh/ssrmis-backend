import multer from "multer";
import { AppError } from "../utils/AppError.js";
import { logger } from "../config/logger.js";

export const notFoundHandler = (_req, _res, next) => next(new AppError(404, "NOT_FOUND", "That endpoint does not exist."));

// ONE place that turns every error into a safe JSON answer.
// Users only ever see messages we wrote ourselves. Raw database/server errors stay in the logs.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  let status = 500;
  let code = "INTERNAL_ERROR";
  let message = "Something went wrong on our side. Please try again.";
  let details;

  if (err instanceof AppError) {
    ({ status, code, message, details } = err);
  } else if (err instanceof multer.MulterError) {
    status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    code = err.code === "LIMIT_FILE_SIZE" ? "FILE_TOO_LARGE" : "UPLOAD_ERROR";
    message = err.code === "LIMIT_FILE_SIZE" ? "File is bigger than 2 MB." : "The upload could not be processed.";
  } else if (err?.type === "entity.parse.failed") {
    status = 400; code = "INVALID_JSON"; message = "The request body is not valid JSON.";
  } else if (err?.type === "entity.too.large") {
    status = 413; code = "BODY_TOO_LARGE"; message = "The request body is too large.";
  } else if (err?.code === "P2002") {
    status = 409; code = "CONFLICT"; message = "A record with those details already exists.";
  } else if (err?.code === "P2025") {
    status = 404; code = "NOT_FOUND"; message = "That record was not found.";
  }

  if (status >= 500) logger.error({ err, path: req.path, method: req.method, userId: req.auth?.user?.id }, "unhandled error");

  const body = { error: { code, message } };
  if (details !== undefined) body.error.details = details;
  res.status(status).json(body);
}
