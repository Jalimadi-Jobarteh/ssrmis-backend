import { z } from "zod";
import { pagination, searchText, statusEnum, idParam, emptyToUndefined } from "./common.js";

export const createRequestBody = z.object({
  serviceId: z.coerce.number().int().positive().max(2_147_483_647),
  details: z.string().trim().min(5, "Please describe your request (at least 5 characters).").max(2000, "Details must be 2000 characters or fewer."),
});

export const commentBody = z.object({ body: z.string().trim().min(1, "Write a comment first.").max(1000, "Comments must be 1000 characters or fewer.") });

export const listQuery = z.object({ ...pagination, q: searchText, status: emptyToUndefined(statusEnum) });

export const statusBody = z.object({
  status: statusEnum,
  note: z.string().trim().max(1000).optional().transform((v) => v || undefined),
});

export const requestIdParams = z.object({ id: idParam });
export const documentParams = z.object({ id: idParam, docId: z.string().uuid() });
