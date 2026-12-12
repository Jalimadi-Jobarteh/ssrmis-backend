// An error we throw ON PURPOSE with a safe message for the client.
// Anything that is NOT an AppError is treated as a bug and shown to the user as a generic 500.
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (msg, code = "BAD_REQUEST", details) => new AppError(400, code, msg, details);
export const unauthenticated = (msg = "Please log in to continue.", code = "UNAUTHENTICATED") => new AppError(401, code, msg);
export const forbidden = (msg = "You do not have permission to do that.", code = "FORBIDDEN") => new AppError(403, code, msg);
export const notFound = (msg = "That record was not found.") => new AppError(404, "NOT_FOUND", msg);
export const conflict = (msg, code = "CONFLICT", details) => new AppError(409, code, msg, details);
