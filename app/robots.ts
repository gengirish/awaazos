import type { MetadataRoute } from "next";

import { siteOrigin } from "@/lib/canonical-host";
import { crawlableDeployment, robotsFor } from "@/lib/robots";

/**
 * /robots.txt (rules in lib/robots.ts). Reads env only, no data, so it is built once per deploy.
 * Outside the auth middleware (middleware.ts matcher). An old host serves it too; its Sitemap
 * line names the canonical host.
 */
export default function robots(): MetadataRoute.Robots {
  return robotsFor({
    origin: siteOrigin(process.env),
    crawlable: crawlableDeployment(process.env.VERCEL_ENV),
  });
}
