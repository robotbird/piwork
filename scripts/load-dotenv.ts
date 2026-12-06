import { config } from "dotenv";

/**
 * Must be the first import of a script that touches the database: the query
 * layer opens its connection when its modules are evaluated, so the
 * environment has to be in place before them (the same rule as
 * tests/support/db-env.ts). `.env.local` wins over `.env`, and what the
 * process already has wins over both.
 */
config({ path: ".env.local", quiet: true });
config({ path: ".env", quiet: true });
