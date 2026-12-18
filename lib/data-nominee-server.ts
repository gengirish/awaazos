import type { Nominee } from "@/lib/data-nominee";
import type { CleanNominee } from "@/lib/data-nominee-schema";
import { prisma } from "@/lib/prisma";

/** This person's nominees, in form order (rules in lib/data-nominee.ts). */
export async function loadNominees(userId: string): Promise<Nominee[]> {
  return prisma.dataNominee.findMany({
    where: { userId },
    orderBy: { position: "asc" },
    select: { name: true, email: true, phone: true },
  });
}

/** Replace this person's whole list in one transaction (rule 5). An empty list removes them all. */
export async function saveNominees(userId: string, nominees: readonly CleanNominee[]): Promise<Nominee[]> {
  await prisma.$transaction([
    prisma.dataNominee.deleteMany({ where: { userId } }),
    prisma.dataNominee.createMany({
      data: nominees.map((n, position) => ({ userId, position, name: n.name, email: n.email, phone: n.phone })),
    }),
  ]);
  return loadNominees(userId);
}
