#!/usr/bin/env node
// Deploy gate: fails the production build when Neon has not had every migration
// in prisma/migrations applied. Nothing runs migrations on deploy, so a merge
// whose `prisma migrate deploy` was skipped ships a Prisma client that selects
// columns or tables Postgres does not have, and every route that reads them 500s.
// Failing the build keeps the previous deployment serving.
//
// A database that is AHEAD passes: migrations recorded in `_prisma_migrations`
// that this commit does not have. `migrate deploy` runs before the merge, so
// other branches deploy in between.
//
// Usage:
//   node scripts/check-migrations.mjs          # no-op unless VERCEL_ENV=production (part of `npm run build`)
//   node scripts/check-migrations.mjs --force  # check the database in .env now (`npm run db:check`)
//
// SKIP_MIGRATION_CHECK=1 turns it off (emergency override; remove it after).
// One query per production build; it never runs on a timer, so Neon can sleep.

import { readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_DIR = join(root, "prisma/migrations");
const TAG = "[migrations]";

/** Names of the migration folders in this commit (folders holding a migration.sql). */
export function listLocalMigrations(dir = MIGRATIONS_DIR) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "migration.sql")))
    .map((entry) => entry.name)
    .sort();
}

/**
 * Compares this commit's migrations with the rows of `_prisma_migrations`.
 * - pending: in the repo, not applied to the database (blocks the deploy)
 * - failed:  started on the database and neither finished nor rolled back (blocks:
 *            `migrate deploy` refuses to continue until it is resolved)
 * - ahead:   applied to the database, not in this commit (allowed)
 *
 * @param {string[]} local
 * @param {{ migration_name: string, finished_at: Date | string | null, rolled_back_at: Date | string | null }[]} rows
 */
export function compareMigrations(local, rows) {
  const applied = new Set();
  const failed = new Set();
  for (const row of rows) {
    if (row.rolled_back_at) continue;
    if (row.finished_at) applied.add(row.migration_name);
    else failed.add(row.migration_name);
  }
  // A failed attempt that was later re-run successfully is applied, not failed.
  for (const name of applied) failed.delete(name);

  const localSet = new Set(local);
  return {
    pending: local.filter((name) => !applied.has(name) && !failed.has(name)),
    failed: [...failed].sort(),
    ahead: [...applied].filter((name) => !localSet.has(name)).sort(),
  };
}

async function readAppliedRows() {
  // Imported here so the pure functions above load in tests without a generated client.
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    return await prisma.$queryRaw`SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations`;
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  const force = process.argv.includes("--force");

  if (process.env.SKIP_MIGRATION_CHECK === "1") {
    console.log(`${TAG} skipped: SKIP_MIGRATION_CHECK=1`);
    return 0;
  }
  if (!force && process.env.VERCEL_ENV !== "production") {
    console.log(`${TAG} skipped: not a production build (use --force to check now)`);
    return 0;
  }

  const local = listLocalMigrations();
  let rows;
  try {
    rows = await readAppliedRows();
  } catch (error) {
    // Prisma's message names the host at most, never the password.
    console.error(`${TAG} could not read _prisma_migrations from the database:`);
    console.error(String(error?.message ?? error).trim());
    console.error(`${TAG} Fix the connection, or set SKIP_MIGRATION_CHECK=1 to deploy without the check.`);
    return 1;
  }

  const { pending, failed, ahead } = compareMigrations(local, rows);
  if (ahead.length) {
    console.log(`${TAG} database has ${ahead.length} migration(s) this commit does not (ahead; allowed): ${ahead.join(", ")}`);
  }
  if (!pending.length && !failed.length) {
    console.log(`${TAG} ok: all ${local.length} migrations are applied.`);
    return 0;
  }

  console.error(`${TAG} BLOCKED: the database is behind prisma/migrations.`);
  if (pending.length) console.error(`${TAG} not applied: ${pending.join(", ")}`);
  if (failed.length) {
    console.error(`${TAG} failed, not resolved: ${failed.join(", ")}`);
    console.error(`${TAG} Fix the failed one first: \`npx prisma migrate resolve --rolled-back <name>\` (or --applied).`);
  }
  console.error(`${TAG} Run \`npx prisma migrate deploy\` against Neon (DIRECT_URL), then redeploy.`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code));
}
