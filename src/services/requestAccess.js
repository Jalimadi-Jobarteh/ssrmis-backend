// OBJECT-LEVEL AUTHORIZATION: "may THIS user touch THIS request?"
// The rule is turned into a database filter, so a request the user may not see simply does not
// exist for them: they receive 404 (not 403), which also stops people probing for valid ids.
import { forbidden } from "../utils/AppError.js";

export function requestScope(user) {
  if (user.role === "STUDENT") return { studentId: user.id };
  if (user.role === "STAFF" && user.departmentId) return { departmentId: user.departmentId };
  throw forbidden();
}
