/**
 * /admin/demo-stores' status filter, read from the URL on the server
 * (`?status=built|sent|expired|claimed`). Anything else, a repeated param
 * included, is ignored: the page shows every store, as if no filter were set.
 *
 * Server-only on purpose: Zod stays out of the page's client bundle. The client
 * gets the parsed value as a prop.
 */
import { z } from "zod";

import { PIPELINE_TILE_ORDER, type PipelineTile } from "@/lib/demo-pipeline";

const statusParam = z.enum(PIPELINE_TILE_ORDER).optional().catch(undefined);

export type PipelineSearchParams = Record<string, string | string[] | undefined>;

export function parsePipelineStatus(params: PipelineSearchParams): PipelineTile | null {
  return statusParam.parse(params.status) ?? null;
}
