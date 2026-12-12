// One shared Prisma client for the whole app. The "adapter" tells Prisma to talk to PostgreSQL
// through the standard `pg` driver.
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { config } from "./env.js";

const adapter = new PrismaPg({ connectionString: config.DATABASE_URL });
export const prisma = new PrismaClient({ adapter, log: ["warn"] });
