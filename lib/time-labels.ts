/**
 * Short IST time labels for cut-offs and holds: "today 9:00 pm", "2 h 15 min
 * left". Pure and client-safe, with no imports, so the orders board can use them
 * without the storefront cart helpers (lib/storefront-order.ts re-exports them).
 */

const IST = "Asia/Kolkata";

function istParts(d: Date): {
  ymd: string;
  weekday: string;
  dayMonth: string;
  time: string;
} {
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
  const weekday = new Intl.DateTimeFormat("en-IN", {
    timeZone: IST,
    weekday: "short",
  }).format(d);
  const dayMonth = new Intl.DateTimeFormat("en-IN", {
    timeZone: IST,
    day: "numeric",
    month: "short",
  }).format(d);
  const time = new Intl.DateTimeFormat("en-IN", {
    timeZone: IST,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(d)
    .toLowerCase();
  return { ymd, weekday, dayMonth, time };
}

/**
 * "today 9:00 pm" / "tomorrow 9:00 pm" / "Fri 9:00 pm" (within a week) /
 * "Fri 16 Oct, 9:00 pm" (further out). IST.
 */
export function formatIstDeadline(d: Date, now: Date = new Date()): string {
  const p = istParts(d);
  const today = istParts(now).ymd;
  const tomorrow = istParts(new Date(now.getTime() + 24 * 60 * 60 * 1000)).ymd;
  if (p.ymd === today) return `today ${p.time}`;
  if (p.ymd === tomorrow) return `tomorrow ${p.time}`;
  const diff = d.getTime() - now.getTime();
  if (diff > 0 && diff < 6 * 24 * 60 * 60 * 1000) return `${p.weekday} ${p.time}`;
  return `${p.weekday} ${p.dayMonth}, ${p.time}`;
}

/**
 * "1 day 4 h left" / "2 h 15 min left" / "45 min left"; null when past or more
 * than a week away. Days drop the minutes: "1 day 4 h", never "1 day 4 h 12 min".
 */
export function formatTimeLeft(until: Date, now: Date = new Date()): string | null {
  const ms = until.getTime() - now.getTime();
  if (ms <= 0 || ms > 7 * 24 * 60 * 60 * 1000) return null;
  const totalMin = Math.max(1, Math.ceil(ms / 60_000));
  if (totalMin >= 24 * 60) {
    const days = Math.floor(totalMin / (24 * 60));
    const hours = Math.floor((totalMin % (24 * 60)) / 60);
    const dayPart = `${days} ${days === 1 ? "day" : "days"}`;
    return hours === 0 ? `${dayPart} left` : `${dayPart} ${hours} h left`;
  }
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min left`;
  return m === 0 ? `${h} h left` : `${h} h ${m} min left`;
}

/** Whole minutes left on an unpaid order's stock hold (0 when lapsed). */
export function holdMinutesLeft(createdAt: Date, holdMinutes: number, now: Date = new Date()): number {
  const ms = createdAt.getTime() + holdMinutes * 60_000 - now.getTime();
  return ms <= 0 ? 0 : Math.ceil(ms / 60_000);
}
