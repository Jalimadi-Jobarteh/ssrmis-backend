// THE REQUEST LIFECYCLE. This is the single place that defines which status changes are legal.
//
//   SUBMITTED ──► IN_PROGRESS ──► APPROVED   (final)
//                  │   ▲    └───► REJECTED   (final)
//                  ▼   │
//             MORE_INFO_NEEDED
//
// APPROVED and REJECTED are final. Only an administrator can reopen them.
import { AppError } from "../utils/AppError.js";

export const STATUSES = ["SUBMITTED", "IN_PROGRESS", "MORE_INFO_NEEDED", "APPROVED", "REJECTED"];

export const TRANSITIONS = {
  SUBMITTED: ["IN_PROGRESS"],
  IN_PROGRESS: ["MORE_INFO_NEEDED", "APPROVED", "REJECTED"],
  MORE_INFO_NEEDED: ["IN_PROGRESS"],
  APPROVED: [],
  REJECTED: [],
};

export const FINAL_STATUSES = ["APPROVED", "REJECTED"];
export const isFinal = (status) => FINAL_STATUSES.includes(status);

// The student must be told WHY these decisions were made, so an explanation is mandatory.
export const NOTE_REQUIRED = ["MORE_INFO_NEEDED", "REJECTED"];

// A reopened request goes back to work in progress.
export const REOPEN_TARGET = "IN_PROGRESS";

export const STATUS_LABELS = {
  SUBMITTED: "Submitted",
  IN_PROGRESS: "In Progress",
  MORE_INFO_NEEDED: "More Info Needed",
  APPROVED: "Approved",
  REJECTED: "Rejected",
};

export const allowedTransitions = (from) => TRANSITIONS[from] ?? [];

export function assertTransition(from, to) {
  if (!allowedTransitions(from).includes(to)) {
    throw new AppError(409, "INVALID_TRANSITION", `A request that is "${STATUS_LABELS[from]}" cannot be moved to "${STATUS_LABELS[to] ?? to}".`, {
      from,
      to,
      allowed: allowedTransitions(from),
    });
  }
}
