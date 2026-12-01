import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { compareMigrations, listLocalMigrations } from "@/scripts/check-migrations.mjs";

const done = (name: string) => ({ migration_name: name, finished_at: new Date(), rolled_back_at: null });

describe("compareMigrations (deploy gate for unapplied migrations)", () => {
  it("passes when every local migration is applied", () => {
    expect(compareMigrations(["0_init", "20261125000000_expenses"], [done("0_init"), done("20261125000000_expenses")])).toEqual({
      pending: [],
      failed: [],
      ahead: [],
    });
  });

  it("blocks a migration that was never applied", () => {
    const result = compareMigrations(["0_init", "20261201000000_new"], [done("0_init")]);
    expect(result.pending).toEqual(["20261201000000_new"]);
  });

  it("allows a database that is ahead of this commit", () => {
    const result = compareMigrations(["0_init"], [done("0_init"), done("20261202000000_other_branch")]);
    expect(result).toEqual({ pending: [], failed: [], ahead: ["20261202000000_other_branch"] });
  });

  it("reports a failed migration as failed, not pending", () => {
    const result = compareMigrations(["0_init", "20261201000000_new"], [
      done("0_init"),
      { migration_name: "20261201000000_new", finished_at: null, rolled_back_at: null },
    ]);
    expect(result.failed).toEqual(["20261201000000_new"]);
    expect(result.pending).toEqual([]);
  });

  it("treats a rolled-back attempt as not applied, and a later success as applied", () => {
    const rolledBack = { migration_name: "20261201000000_new", finished_at: null, rolled_back_at: new Date() };
    expect(compareMigrations(["20261201000000_new"], [rolledBack]).pending).toEqual(["20261201000000_new"]);
    expect(compareMigrations(["20261201000000_new"], [rolledBack, done("20261201000000_new")])).toEqual({
      pending: [],
      failed: [],
      ahead: [],
    });
  });
});

describe("listLocalMigrations", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("lists folders with a migration.sql, sorted, and skips everything else", () => {
    dir = mkdtempSync(join(tmpdir(), "migrations-"));
    for (const name of ["20261125000000_b", "0_init"]) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "migration.sql"), "SELECT 1;");
    }
    mkdirSync(join(dir, "empty_folder"));
    writeFileSync(join(dir, "migration_lock.toml"), 'provider = "postgresql"');

    expect(listLocalMigrations(dir)).toEqual(["0_init", "20261125000000_b"]);
  });

  it("finds this repo's migrations, starting with the 0_init baseline", () => {
    expect(listLocalMigrations()[0]).toBe("0_init");
  });
});
