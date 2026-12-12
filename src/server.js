import { createApp } from "./app.js";
import { config } from "./config/env.js";
import { logger } from "./config/logger.js";
import { prisma } from "./config/db.js";
import * as notifications from "./services/notificationService.js";

const app = createApp();
const server = app.listen(config.PORT, () => logger.info({ port: config.PORT, env: config.NODE_ENV, trustProxy: config.TRUST_PROXY }, "SSRMIS API listening"));

// Finish in-flight requests and emails, then close the database connection.
async function shutdown(signal) {
  logger.info({ signal }, "shutting down");
  server.close(async () => {
    await notifications.idle();
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
