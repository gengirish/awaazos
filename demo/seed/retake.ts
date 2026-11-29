import { PrismaClient } from "@prisma/client";

/**
 * A scene that films sign-up must start from no account: the email and store
 * link it types are fixed so every take looks the same. This removes what an
 * earlier take of that scene created, on a localhost database only (the same
 * guard as e2e/helpers/billing-db.ts). Deleting the vendor cascades its
 * settings, items and staff rows; the user goes after it.
 */
export async function forgetEarlierTake({ email, slug }: { email: string; slug: string }): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
    throw new Error("forgetEarlierTake runs on a localhost DATABASE_URL only.");
  }
  const db = new PrismaClient({ datasources: { db: { url } } });
  try {
    await db.vendor.deleteMany({ where: { slug } });
    await db.user.deleteMany({ where: { email } });
  } finally {
    await db.$disconnect();
  }
}
