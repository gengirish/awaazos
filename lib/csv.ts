/**
 * CSV cells shared by the exports a seller downloads (profit, orders). Pure and
 * client-safe.
 *
 * - Amounts are rupees with two decimals built from integer paise (no floats,
 *   no grouping commas, no ₹), so Excel and Sheets can SUM the column.
 * - Text cells are escaped and guarded against spreadsheet formula injection:
 *   one that starts with = + - @ (or a tab / CR) gets a leading apostrophe, so
 *   a buyer named `=HYPERLINK(...)` is shown as text, never run.
 */

/** "-1234.50" from integer paise, no grouping, no floats. */
export function csvRupees(paise: number): string {
  if (!Number.isInteger(paise)) throw new Error("paise must be an integer");
  const abs = Math.abs(paise);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return `${paise < 0 ? "-" : ""}${whole}.${frac < 10 ? "0" : ""}${frac}`;
}

/** A text cell: formula-guarded, quoted when it holds a comma, quote or line break. */
export function csvText(value: string): string {
  let s = value;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * A whole file for Excel: UTF-8 byte order mark first (without it Excel reads
 * the file as ANSI and garbles ₹ and Hindi / Kannada names), CRLF line ends.
 * Cells must already be escaped.
 */
export function csvFileForExcel(rows: readonly (readonly string[])[]): string {
  return `﻿${rows.map((r) => r.join(",")).join("\r\n")}\r\n`;
}
