// The human-friendly reference shown to students and in emails: request 12 -> "SSR-000012".
export const formatReference = (id) => `SSR-${String(id).padStart(6, "0")}`;
