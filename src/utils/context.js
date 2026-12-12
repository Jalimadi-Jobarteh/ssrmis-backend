// Who/where a request came from, for the audit trail.
export const requestContext = (req) => ({ ip: req.ip, userAgent: (req.get("user-agent") ?? "").slice(0, 255) });
