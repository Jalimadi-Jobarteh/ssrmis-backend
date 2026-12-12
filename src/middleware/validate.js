import { AppError } from "../utils/AppError.js";

// validate({ body, query, params }) parses each part with a zod schema.
// The CLEANED values are placed on req.valid. Handlers must use req.valid, never req.body directly.
export const validate = (schemas) => (req, _res, next) => {
  const out = {};
  const problems = [];
  for (const part of ["params", "query", "body"]) {
    if (!schemas[part]) continue;
    const result = schemas[part].safeParse(req[part] ?? {});
    if (result.success) out[part] = result.data;
    else for (const i of result.error.issues) problems.push({ field: i.path.join(".") || part, message: i.message });
  }
  if (problems.length) return next(new AppError(400, "VALIDATION_ERROR", problems[0].message, problems));
  req.valid = out;
  next();
};
