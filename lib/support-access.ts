/**
 * Read-only support access: the store's OWNER lets platform support look at
 * the store for a while (Settings → Help from support). Plan and the full
 * rules: docs/SUPPORT_VIEW_PLAN.md. Pure and client-safe; the database side is
 * lib/support-access-server.ts.
 *
 * 1. Only the store's OWNER turns it on or off, and never on a demo store
 *    (its owner is our own demo account). A platform role is not consent.
 * 2. It lasts 24 hours or 7 days, the owner's pick; nothing longer.
 * 3. A grant is live while `now < endsAt` and `revokedAt` is null, compared on
 *    every read. Nothing is written when it ends (no timers).
 * 4. One live grant per store. Turning it on again while it is live moves that
 *    grant's end to the new pick, counted from now; turning it off stamps
 *    `revokedAt` on every live grant of the store.
 * 5. Support views are logged (`SupportAccessLog`: screen and time, never
 *    buyer data) and the owner sees the latest under the switch.
 * 6. Ended grants and their logs are deleted a year after they end
 *    (lib/retention-server.ts, the daily retention cron).
 */

export const SUPPORT_ACCESS_HOURS = [24, 168] as const;
export type SupportAccessHours = (typeof SUPPORT_ACCESS_HOURS)[number];
export const DEFAULT_SUPPORT_ACCESS_HOURS: SupportAccessHours = 24;

/** How many of the latest support views the owner sees. */
export const SUPPORT_LOG_SHOWN = 20;

/** Rule 6. The Privacy page states this number. */
export const SUPPORT_ACCESS_RETENTION_DAYS = 365;

/** The screens of the support view, as stored in `SupportAccessLog.view`. */
export const SUPPORT_VIEWS = ["orders", "order", "menu", "drops", "settings"] as const;
export type SupportView = (typeof SUPPORT_VIEWS)[number];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function isSupportAccessHours(value: unknown): value is SupportAccessHours {
  return SUPPORT_ACCESS_HOURS.includes(value as SupportAccessHours);
}

/** "24 hours" / "7 days". */
export function supportAccessHoursLabel(hours: SupportAccessHours): string {
  return hours === 168 ? "7 days" : "24 hours";
}

/** Rule 3. */
export function grantIsLive(grant: { endsAt: Date; revokedAt: Date | null }, now: Date = new Date()): boolean {
  return grant.revokedAt === null && now.getTime() < grant.endsAt.getTime();
}

/** Rule 4: a new or re-picked grant ends this long from now. */
export function grantEndsAt(hours: SupportAccessHours, now: Date = new Date()): Date {
  return new Date(now.getTime() + hours * HOUR_MS);
}

/** Rule 6: grants that ended (or were turned off) before this are deleted. */
export function supportAccessRetentionCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - SUPPORT_ACCESS_RETENTION_DAYS * DAY_MS);
}

/**
 * What the owner reads for one logged view: "your orders". `{catalogue}` is
 * filled by the caller (lib/store-vocabulary.ts `fillVocabulary`). A screen
 * this build doesn't know reads as "your store".
 */
export function supportViewLabel(view: string): string {
  switch (view) {
    case "orders":
      return "your orders";
    case "order":
      return "one of your orders";
    case "menu":
      return "your {catalogue}";
    case "drops":
      return "your pre-orders";
    case "settings":
      return "your settings";
    default:
      return "your store";
  }
}
