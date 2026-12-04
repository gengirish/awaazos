"use server";

import { notFound, redirect } from "next/navigation";

import { requireUser } from "@/lib/auth";
import { approveRequest } from "@/lib/store-builder/approvals-server";

/**
 * The ONLY caller of approveRequest (lib/store-builder/approvals-server.ts): the owner's
 * press of "Approve revision N" on /approve/<requestId>, in their signed-in browser session.
 * Next.js checks the Origin of every server action; the reviewer is the session's user,
 * never anything in the form; the hidden revision must equal the draft's current revision.
 */

/** The signed-in user's id, or null (no session, or a session older than the last password reset). Not exported: every export of a "use server" file is a callable action. */
async function sessionUserId(): Promise<string | null> {
  try {
    const { user } = await requireUser();
    return user.id;
  } catch {
    return null;
  }
}

const ID_PATTERN = /^[a-z0-9]{10,40}$/;

export async function approveRevisionAction(formData: FormData): Promise<void> {
  const requestId = String(formData.get("requestId") ?? "");
  const revision = Number(formData.get("revision"));
  if (!ID_PATTERN.test(requestId)) notFound();
  const userId = await sessionUserId();
  if (!userId) redirect(`/sign-in?callbackUrl=${encodeURIComponent(`/approve/${requestId}`)}`);

  const outcome = await approveRequest(userId, requestId, { channel: "web", revision });
  if (outcome.kind === "not_found") notFound();
  redirect(`/approve/${requestId}?result=${outcome.kind}`);
}
