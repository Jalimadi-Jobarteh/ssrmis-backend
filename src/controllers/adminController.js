import * as users from "../services/adminUsers.js";
import * as catalog from "../services/adminCatalog.js";
import * as reports from "../services/adminReports.js";
import * as requests from "../services/requestService.js";
import { requestContext } from "../utils/context.js";

const cfg = (req) => req.app.locals.config;
const admin = (req) => req.auth.user;

export async function dashboard(_req, res) { res.json({ data: await reports.dashboard() }); }
export async function auditLogs(req, res) { res.json(await reports.listAuditLogs(req.valid.query)); }

export async function listUsers(req, res) { res.json(await users.listUsers(req.valid.query)); }
export async function changeRole(req, res) { res.json({ data: await users.changeRole(cfg(req), admin(req), req.valid.params.id, req.valid.body, requestContext(req)) }); }
export async function changeDepartment(req, res) { res.json({ data: await users.changeDepartment(admin(req), req.valid.params.id, req.valid.body, requestContext(req)) }); }
export async function setActive(req, res) { res.json({ data: await users.setActive(admin(req), req.valid.params.id, req.valid.body.isActive, requestContext(req)) }); }

export async function listDepartments(_req, res) { res.json({ data: await catalog.listDepartments() }); }
export async function createDepartment(req, res) { res.status(201).json({ data: await catalog.createDepartment(admin(req), req.valid.body, requestContext(req)) }); }
export async function updateDepartment(req, res) { res.json({ data: await catalog.updateDepartment(admin(req), req.valid.params.id, req.valid.body, requestContext(req)) }); }

export async function listServices(_req, res) { res.json({ data: await catalog.listServices() }); }
export async function createService(req, res) { res.status(201).json({ data: await catalog.createService(admin(req), req.valid.body, requestContext(req)) }); }
export async function updateService(req, res) { res.json({ data: await catalog.updateService(admin(req), req.valid.params.id, req.valid.body, requestContext(req)) }); }

export async function listRequests(req, res) { res.json(await requests.adminList(req.valid.query)); }
export async function getRequest(req, res) { res.json({ data: await requests.adminGet(admin(req), req.valid.params.id, requestContext(req)) }); }
export async function reopen(req, res) { res.json({ data: await requests.reopenRequest(cfg(req), admin(req), req.valid.params.id, req.valid.body.reason, requestContext(req)) }); }
