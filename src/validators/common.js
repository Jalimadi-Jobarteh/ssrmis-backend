import { z } from "zod";
import { STATUSES } from "../config/lifecycle.js";

export const idParam = z.coerce.number().int().positive().max(2_147_483_647);
export const uuidParam = z.string().uuid();

export const pagination = {
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};
export const searchText = z.string().trim().max(100).optional();
export const statusEnum = z.enum(STATUSES);
// Empty strings from HTML forms mean "not provided".
export const emptyToUndefined = (schema) => z.preprocess((v) => (v === "" ? undefined : v), schema.optional());
