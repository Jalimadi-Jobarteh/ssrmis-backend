// Controls EXACTLY what leaves the server. Fields such as passwordHash are never listed here,
// so they can never be sent to the browser by accident.
import { formatReference } from "../utils/reference.js";
import { allowedTransitions, isFinal } from "../config/lifecycle.js";

export const userDto = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  departmentId: u.departmentId ?? null,
  department: u.department ? { id: u.department.id, name: u.department.name } : null,
  isActive: u.isActive,
  emailVerified: !!u.emailVerifiedAt,
  createdAt: u.createdAt,
});

export const requestListDto = (r) => ({
  id: r.id,
  reference: formatReference(r.id),
  status: r.status,
  details: r.details,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  service: r.service,
  department: r.department,
  student: r.student,
  documentCount: r._count?.documents ?? undefined,
  commentCount: r._count?.comments ?? undefined,
});

export const documentDto = (d) => ({ id: d.id, originalName: d.originalName, mimeType: d.mimeType, sizeBytes: d.sizeBytes, createdAt: d.createdAt, uploadedById: d.uploadedById });

export const MAX_DOCUMENTS_PER_REQUEST = 5;

// `viewer` decides which action buttons the interface should offer. These flags are only a
// convenience for the UI: every action is checked AGAIN by the server when it is attempted.
export function requestDetailDto(r, viewer) {
  const own = viewer.role === "STUDENT" && r.studentId === viewer.id;
  const staffInDept = viewer.role === "STAFF" && r.departmentId === viewer.departmentId && r.studentId !== viewer.id;
  return {
    ...requestListDto(r),
    student: r.student,
    assignedStaff: r.assignedStaff ?? null,
    documents: r.documents.map(documentDto),
    comments: r.comments.map((c) => ({ id: c.id, body: c.body, createdAt: c.createdAt, author: c.author })),
    history: r.history.map((h) => ({ id: h.id, fromStatus: h.fromStatus, toStatus: h.toStatus, note: h.note, createdAt: h.createdAt, changedBy: h.changedBy })),
    actions: {
      allowedStatuses: staffInDept ? allowedTransitions(r.status) : [],
      canComment: own ? !isFinal(r.status) : viewer.role === "STAFF" && r.departmentId === viewer.departmentId,
      canUploadDocument: own && !isFinal(r.status) && r.documents.length < MAX_DOCUMENTS_PER_REQUEST,
      canReopen: viewer.role === "ADMIN" && isFinal(r.status),
    },
  };
}

export const requestDetailInclude = {
  service: { select: { id: true, name: true } },
  department: { select: { id: true, name: true } },
  student: { select: { id: true, name: true, email: true } },
  assignedStaff: { select: { id: true, name: true } },
  documents: { orderBy: { createdAt: "asc" } },
  comments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { author: { select: { id: true, name: true, role: true } } } },
  history: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { changedBy: { select: { id: true, name: true, role: true } } } },
};
