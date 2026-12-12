# Building the app is NOT the same as changing the database

Before Phase 4 the `build` script was `prisma generate && prisma migrate deploy`: it **changed the production
database every time the app was built**. That is risky: a build can run many times (retries, preview builds, rollbacks)
and a migration that fails halfway can leave the database half-changed while the old code keeps running.

Now there are separate commands, and each does one thing:

| Command | What it does | Touches the database? |
|---|---|---|
| `npm run build` | `prisma generate`: creates the Prisma client code from `schema.prisma` | **No** |
| `npm start` | starts the server | No schema changes |
| `npm run db:deploy` | `prisma migrate deploy`: applies pending migration files, nothing else | **Yes** (only this one, on purpose) |
| `npm run db:migrate` | `prisma migrate dev`: for development only; creates new migrations | dev database only |
| `npm run db:seed` | creates departments/services (+ optional first admin) | Yes (safe to repeat) |

Rule of thumb for deployment (Phase 7 will give exact steps): **deploy the code, then run `npm run db:deploy` as its own,
deliberate step** (from your computer against the production `DATABASE_URL`, or as a separate release command), and
only start the new version after it succeeded. Take a database backup before migrations that change existing tables.
