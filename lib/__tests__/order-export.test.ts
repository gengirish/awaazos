import { describe, expect, it } from "vitest";

import { csvFileForExcel } from "@/lib/csv";
import {
  buildOrderExportCsv,
  type ExportDrop,
  type ExportOrder,
  ORDER_EXPORT_COLUMNS,
  orderExportFilename,
  orderExportRows,
} from "@/lib/order-export";

const drop: ExportDrop = {
  id: "drop1",
  title: "Saturday bakes",
  // 17:00–19:00 IST on 06/12/2026.
  fulfilmentStartsAt: "2026-12-06T11:30:00.000Z",
  fulfilmentEndsAt: "2026-12-06T13:30:00.000Z",
};

function order(over: Partial<ExportOrder>): ExportOrder {
  return {
    dispatchDay: "2026-12-06",
    billNumber: "AWZ-20261204-0001",
    createdAt: "2026-12-04T05:00:00.000Z",
    dropId: null,
    customerName: "Divya",
    customerPhone: "+919848054331",
    fulfilmentType: "PICKUP",
    deliveryLocality: null,
    fulfilAt: null,
    fulfilUntil: null,
    paymentMethod: "UPI",
    paymentStatus: "PAID",
    totalPaise: 30000,
    holdsStock: true,
    displayState: "PAID",
    items: [{ name: "Sourdough", qty: 1, priceInPaise: 30000, totalPaise: 30000 }],
    ...over,
  };
}

/** The file as rows of cells (the fixtures hold no commas or quotes). */
function parse(csv: string): string[][] {
  return csv
    .replace(/^﻿/, "")
    .split("\r\n")
    .filter((l) => l !== "")
    .map((l) => l.split(","));
}

function cell(row: string[], header: string): string {
  const i = ORDER_EXPORT_COLUMNS.findIndex((c) => c.header === header);
  if (i < 0) throw new Error(`no column ${header}`);
  return row[i]!;
}

describe("order export columns", () => {
  it("pins the header row (change it only to match a seller's own sheet)", () => {
    expect(ORDER_EXPORT_COLUMNS.map((c) => c.header)).toEqual([
      "Dispatch date",
      "Time",
      "Bill no.",
      "Ordered on",
      "From",
      "Customer",
      "Phone (last 4)",
      "Pickup or delivery",
      "Area",
      "Item",
      "Qty",
      "Free gift",
      "Price each",
      "Line total",
      "Order total",
      "Payment",
      "To collect",
      "Packed",
    ]);
  });
});

describe("buildOrderExportCsv", () => {
  it("is UTF-8 with a BOM and CRLF line ends, for Excel", () => {
    const csv = buildOrderExportCsv([order({})], [], "Menu order");
    expect(csv.startsWith("﻿Dispatch date,")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    expect(csv.replace(/\r\n/g, "")).not.toMatch(/\n/);
  });

  it("writes one row per item line, order amounts on the first row only", () => {
    const o = order({
      dropId: drop.id,
      billNumber: "AWZ-20261204-0002",
      totalPaise: 68000,
      paymentMethod: "CASH",
      paymentStatus: "PENDING",
      displayState: "PAY_ON_DELIVERY",
      items: [
        { name: "Sourdough", qty: 2, priceInPaise: 30000, totalPaise: 60000 },
        { name: "Brownie", qty: 1, priceInPaise: 8000, totalPaise: 8000 },
        { name: "Cookie (free gift)", qty: 1, priceInPaise: 0, totalPaise: 0, isGift: true },
      ],
    });
    const [, first, second, gift] = parse(buildOrderExportCsv([o], [drop], "Menu order"));

    expect(cell(first!, "Dispatch date")).toBe("06/12/2026");
    expect(cell(first!, "Time")).toBe("5–7 pm");
    expect(cell(first!, "Ordered on")).toBe("04/12/2026");
    expect(cell(first!, "From")).toBe("Saturday bakes");
    expect(cell(first!, "Item")).toBe("Sourdough");
    expect(cell(first!, "Qty")).toBe("2");
    expect(cell(first!, "Price each")).toBe("300.00");
    expect(cell(first!, "Line total")).toBe("600.00");
    expect(cell(first!, "Order total")).toBe("680.00");
    expect(cell(first!, "Payment")).toBe("Cash to collect");
    expect(cell(first!, "To collect")).toBe("680.00");

    // Text repeats so a filter keeps whole orders; amounts don't, so a SUM is right.
    expect(cell(second!, "Bill no.")).toBe("AWZ-20261204-0002");
    expect(cell(second!, "Customer")).toBe("Divya");
    expect(cell(second!, "Order total")).toBe("");
    expect(cell(second!, "To collect")).toBe("");
    expect(cell(gift!, "Free gift")).toBe("Yes");
    expect(cell(gift!, "Line total")).toBe("0.00");
  });

  it("keeps the phone to its last 4 digits and leaves the address out", () => {
    const o = order({ fulfilmentType: "DELIVERY", deliveryLocality: "Yelahanka" });
    const csv = buildOrderExportCsv([o], [], "Menu order");
    const [, row] = parse(csv);
    expect(cell(row!, "Phone (last 4)")).toBe("XXXXXX4331");
    expect(cell(row!, "Pickup or delivery")).toBe("Delivery");
    expect(cell(row!, "Area")).toBe("Yelahanka");
    expect(csv).not.toContain("9848054331");
  });

  it("names a menu order and its slot", () => {
    const o = order({ fulfilAt: "2026-12-06T11:30:00.000Z", fulfilUntil: "2026-12-06T13:30:00.000Z" });
    const [, row] = parse(buildOrderExportCsv([o], [], "Menu order"));
    expect(cell(row!, "From")).toBe("Menu order");
    expect(cell(row!, "Time")).toBe("5–7 pm");
  });

  it("stops typed text running as a formula", () => {
    const o = order({ customerName: "=HYPERLINK(1)", items: [{ name: "+Cake", qty: 1, priceInPaise: 100, totalPaise: 100 }] });
    const [, row] = parse(buildOrderExportCsv([o], [], "Menu order"));
    expect(cell(row!, "Customer")).toBe("'=HYPERLINK(1)");
    expect(cell(row!, "Item")).toBe("'+Cake");
  });

  it("leaves To collect empty once paid, and shows the balance after an advance", () => {
    const paid = parse(buildOrderExportCsv([order({})], [], "Menu order"))[1]!;
    expect(cell(paid, "To collect")).toBe("");
    const advance = order({ paymentStatus: "PENDING", paymentMethod: "UPI", totalPaise: 50000, advancePaidPaise: 20000 });
    const row = parse(buildOrderExportCsv([advance], [], "Menu order"))[1]!;
    expect(cell(row, "Payment")).toBe("Not paid yet");
    expect(cell(row, "To collect")).toBe("300.00");
  });
});

describe("orderExportRows", () => {
  it("takes the prep sheet's orders only: no cancelled or lapsed ones", () => {
    const rows = orderExportRows(
      [
        order({ billNumber: "A" }),
        order({ billNumber: "B", displayState: "CANCELLED" }),
        order({ billNumber: "C", holdsStock: false, displayState: "EXPIRED" }),
      ],
      [],
      "Menu order",
    );
    expect(rows.map((r) => r.order.billNumber)).toEqual(["A"]);
  });

  it("sorts by dispatch day, keeping first come first within a day", () => {
    const rows = orderExportRows(
      [
        order({ billNumber: "later-day", dispatchDay: "2026-12-07" }),
        order({ billNumber: "first", dispatchDay: "2026-12-06" }),
        order({ billNumber: "second", dispatchDay: "2026-12-06" }),
      ],
      [],
      "Menu order",
    );
    expect(rows.map((r) => r.order.billNumber)).toEqual(["first", "second", "later-day"]);
  });
});

describe("csvFileForExcel and filenames", () => {
  it("joins escaped cells", () => {
    expect(csvFileForExcel([["a", "b"], ["1", "2"]])).toBe("﻿a,b\r\n1,2\r\n");
  });

  it("names the file by store and days, never by customer", () => {
    expect(orderExportFilename("sams-bakes", "2026-12-06", "2026-12-06")).toBe("sams-bakes-orders-2026-12-06.csv");
    expect(orderExportFilename("sams-bakes", "2026-12-01", "2026-12-07")).toBe(
      "sams-bakes-orders-2026-12-01-to-2026-12-07.csv",
    );
  });
});
