import { z } from "zod";

/**
 * The response shapes CLAUDE.md lists for API routes, as a type: a read or create answers
 * `{ data }`, a refusal `{ error }` (a Zod failure adds `issues`). New routes use it, and
 * validate the body with `apiDataSchema` on the way out and, in the browser, on the way in.
 * Pure and client-safe.
 */
export type ApiResponse<T> = { data: T } | { error: string; issues?: unknown };

export function apiDataSchema<T extends z.ZodType>(schema: T) {
  return z.object({ data: schema });
}

export const apiErrorSchema = z.object({ error: z.string(), issues: z.unknown().optional() });
