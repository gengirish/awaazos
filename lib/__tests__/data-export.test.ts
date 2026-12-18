import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";

import {
  ACCOUNT_MODEL,
  NOMINEE_MODEL,
  ALWAYS_LEFT_OUT,
  MODELS_NOT_EXPORTED,
  SETTINGS_MODEL,
  STORE_MODEL,
  STORE_TABLES,
  exportCell,
  exportFileName,
  exportHeader,
  readmeText,
  tableCsv,
  type ExportModel,
} from "@/lib/data-export";

/**
 * The export's column lists against the real schema: a new column, or a new
 * table that belongs to a store, fails here until someone decides whether it
 * goes in the seller's download (and secrets never do).
 */

type DmmfField = { name: string; kind: string; type: string };
const models = new Map(
  Prisma.dmmf.datamodel.models.map((m) => [m.name, m.fields as unknown as DmmfField[]]),
);
const columnsOf = (model: string) =>
  (models.get(model) ?? []).filter((f) => f.kind === "scalar" || f.kind === "enum").map((f) => f.name);

const ALL_MODELS: { label: string; model: ExportModel; implied: Readonly<Record<string, string>> }[] = [
  { label: "account.json", model: ACCOUNT_MODEL, implied: {} },
  { label: "account.json (nominees)", model: NOMINEE_MODEL, implied: {} },
  { label: "store.json (store)", model: STORE_MODEL, implied: {} },
  { label: "store.json (settings)", model: SETTINGS_MODEL, implied: {} },
  ...STORE_TABLES.map((t) => ({ label: t.file, model: t as ExportModel, implied: ALWAYS_LEFT_OUT })),
];

/** Column names that smell of a secret; only these are allowed to match. */
const SECRET_NAME = /hash|secret|token|enc$|password|p256dh|^auth$|endpoint/i;
const SAFE_DESPITE_NAME = new Set(["passwordChangedAt"]);

describe("export column lists match the schema", () => {
  for (const { label, model, implied } of ALL_MODELS) {
    it(`${label}: every ${model.model} column is exported or left out with a reason`, () => {
      expect(models.has(model.model), `${model.model} is not a Prisma model`).toBe(true);
      const columns = columnsOf(model.model);
      const left = { ...implied, ...(model.notExported ?? {}) };
      const undecided = columns.filter((c) => !model.fields.includes(c) && !(c in left));
      expect(undecided, `decide: add to fields or notExported in lib/data-export.ts`).toEqual([]);
      const unknown = model.fields.filter((f) => !columns.includes(f));
      expect(unknown).toEqual([]);
      const both = model.fields.filter((f) => f in left);
      expect(both).toEqual([]);
      for (const reason of Object.values(left)) expect(reason.length).toBeGreaterThan(5);
    });

    it(`${label}: exports no secret-looking column`, () => {
      const risky = model.fields.filter((f) => SECRET_NAME.test(f) && !SAFE_DESPITE_NAME.has(f));
      expect(risky).toEqual([]);
    });
  }

  it("every table that belongs to a store is exported or listed as not exported", () => {
    const covered = new Set<string>([
      "Vendor",
      "VendorSettings",
      ...STORE_TABLES.map((t) => t.model),
      ...Object.keys(MODELS_NOT_EXPORTED),
    ]);
    const storeModels = [...models.entries()]
      .filter(([name, fields]) => name !== "Vendor" && fields.some((f) => f.name === "vendorId"))
      .map(([name]) => name);
    expect(storeModels.filter((m) => !covered.has(m))).toEqual([]);
    for (const m of Object.keys(MODELS_NOT_EXPORTED)) expect(models.has(m), m).toBe(true);
  });

  it("file names are unique and every table has an id column first", () => {
    const files = STORE_TABLES.map((t) => t.file);
    expect(new Set(files).size).toBe(files.length);
    for (const t of STORE_TABLES) expect(t.fields[0], t.file).toBe("id");
  });

  it("orders.csv carries the buyer's full details (the written exception) but not the private links", () => {
    const orders = STORE_TABLES.find((t) => t.file === "orders.csv")!;
    for (const f of ["customerName", "customerPhone", "deliveryAddress"]) expect(orders.fields).toContain(f);
    for (const f of ["orderToken", "riderToken", "paymentProofUrl"]) expect(orders.fields).not.toContain(f);
  });

  it("every table is scoped to the store it is exported for", () => {
    for (const t of STORE_TABLES) {
      expect(JSON.stringify(t.scope("v-1")), t.file).toContain('"vendorId":"v-1"');
    }
  });
});

describe("exportCell / exportHeader", () => {
  it("writes money as rupees and renames the column", () => {
    expect(exportHeader("totalPaise")).toBe("totalRupees");
    expect(exportHeader("priceInPaise")).toBe("priceRupees");
    expect(exportHeader("qty")).toBe("qty");
    expect(exportCell("totalPaise", 114900)).toBe("1149.00");
    expect(exportCell("discountPaise", -505)).toBe("-5.05");
    expect(exportCell("qty", 3)).toBe("3");
  });

  it("writes times in IST and day columns as a day", () => {
    expect(exportCell("createdAt", new Date("2026-12-13T20:00:00Z"))).toBe('"14/12/2026, 01:30"');
    expect(exportCell("date", new Date("2026-12-13T00:00:00Z"), true)).toBe("13/12/2026");
  });

  it("guards text against spreadsheet formulas and quotes commas", () => {
    expect(exportCell("customerName", "=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(exportCell("deliveryAddress", "12, MG Road")).toBe('"12, MG Road"');
  });

  it("handles empty, yes/no, lists and JSON", () => {
    expect(exportCell("note", null)).toBe("");
    expect(exportCell("note", undefined)).toBe("");
    expect(exportCell("isAvailable", true)).toBe("yes");
    expect(exportCell("isAvailable", false)).toBe("no");
    expect(exportCell("tags", ["veg", "sweet"])).toBe("veg; sweet");
    expect(exportCell("highlights", { a: 1 })).toBe('"{""a"":1}"');
  });
});

describe("tableCsv", () => {
  it("is an Excel file: BOM, header row, CRLF", () => {
    const csv = tableCsv({ model: "X", fields: ["id", "name", "totalPaise"] }, [{ id: "a", name: "Chai", totalPaise: 2000 }]);
    expect(csv).toBe("﻿id,name,totalRupees\r\na,Chai,20.00\r\n");
  });
});

describe("readmeText / exportFileName", () => {
  const now = new Date("2026-12-13T20:00:00Z");

  it("lists each store folder and every file", () => {
    const text = readmeText({ email: "a@b.in", now, stores: [{ name: "Sam Store", slug: "sam-store" }] });
    expect(text).toContain("a@b.in");
    expect(text).toContain("stores/sam-store/");
    for (const t of STORE_TABLES) expect(text).toContain(t.file);
    expect(text).toContain("phone numbers");
  });

  it("says why there are no folders when the person owns no store", () => {
    const text = readmeText({ email: "a@b.in", now, stores: [] });
    expect(text).toContain("don't own a store");
    expect(text).not.toContain("orders.csv");
  });

  it("names the file by the IST day", () => {
    expect(exportFileName(now)).toBe("awaazdo-data-2026-12-14.zip");
  });
});
