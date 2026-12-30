"use client";

import { KeyRound, Mail } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { CopyAffiliateLink } from "@/components/admin/AffiliateActions";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AFFILIATE_ERROR_TEXT, AFFILIATE_LOGIN_LINK_DAYS } from "@/lib/affiliate";
import { formatIstDate } from "@/lib/datetime";
import { PARTNER_WELCOME_ERROR_TEXT } from "@/lib/partner-welcome";

type Props = {
  partnerId: string;
  name: string;
  /** The account that opens /partner now, if any. */
  loginEmail: string | null;
  /** ISO time the unused sign-in link expires, if there is one. */
  linkExpiresAt: string | null;
  /** The email saved on the partner, where the welcome email goes. */
  partnerEmail: string | null;
  /** The partnership has ended: no welcome email. */
  ended: boolean;
};

type Made = { url: string; expiresAt: string; emailed: boolean | null; to: string | null };

/**
 * The partner's own page (lib/affiliate.ts rule 10): make a single-use sign-in
 * link to send them, or remove their login. The link is shown once, here only.
 * "Email a sign-in link" sends it to the partner's saved email after a confirm
 * that shows the full address (lib/partner-welcome.ts).
 */
export function AffiliateLoginControls({ partnerId, name, loginEmail, linkExpiresAt, partnerEmail, ended }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState(false);
  const canEmail = Boolean(partnerEmail) && !ended;

  async function send(method: "POST" | "DELETE", emailTo: string | null = null) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/affiliates/${partnerId}/login`, {
        method,
        ...(emailTo
          ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirmEmail: emailTo }) }
          : {}),
      });
      const body = (await res.json().catch(() => null)) as {
        error?: string;
        data?: { url: string; expiresAt: string; emailed: boolean | null };
      } | null;
      if (!res.ok) {
        const code = body?.error ?? "";
        setError(PARTNER_WELCOME_ERROR_TEXT[code] ?? AFFILIATE_ERROR_TEXT[code] ?? "Could not save. Try again.");
        return;
      }
      setMade(method === "POST" && body?.data ? { ...body.data, to: emailTo } : null);
      router.refresh();
    } catch {
      setError("Could not save. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const status = loginEmail
    ? `Signs in as ${loginEmail}.`
    : linkExpiresAt
      ? `Sign-in link sent, not used yet (works until ${formatIstDate(new Date(linkExpiresAt))}).`
      : "No login yet.";

  return (
    <div className="space-y-2 text-sm">
      <p className="text-muted-foreground">
        Their own page shows their link, the stores they brought (name and status only), earnings and payouts.{" "}
        {status}
      </p>
      <div className="flex flex-wrap gap-2">
        {canEmail ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => setConfirmEmail(true)}>
            <Mail className="h-4 w-4" aria-hidden="true" />
            {loginEmail || linkExpiresAt ? "Email a new sign-in link" : "Email a sign-in link"}
          </Button>
        ) : null}
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => send("POST")}>
          <KeyRound className="h-4 w-4" aria-hidden="true" />
          {canEmail ? "Make a link to copy" : loginEmail || linkExpiresAt ? "Make a new sign-in link" : "Make a sign-in link"}
        </Button>
        {loginEmail || linkExpiresAt ? (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setConfirmRemove(true)}>
            Remove login
          </Button>
        ) : null}
      </div>
      {!partnerEmail && !ended ? (
        <p className="text-xs text-muted-foreground">
          Add their email under Edit details and terms to have us email the link with their share.
        </p>
      ) : null}
      {made ? (
        <div role="status" className="space-y-2 rounded-md border bg-muted/40 p-3">
          <p className="text-foreground">
            {made.emailed === true
              ? `Emailed to ${made.to} with their link and share. You can also copy it below.`
              : made.emailed === false
                ? `Couldn't email it to ${made.to}. Send this link to ${name} yourself.`
                : `Send this link to ${name} yourself.`}{" "}
            It works once, until {formatIstDate(new Date(made.expiresAt))} ({AFFILIATE_LOGIN_LINK_DAYS} days), and
            won&apos;t be shown again.
            {loginEmail ? " Using it moves their login to whichever account opens it." : ""}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="break-all font-mono text-xs text-foreground">{made.url}</span>
            <CopyAffiliateLink url={made.url} />
          </div>
        </div>
      ) : null}
      {canEmail && partnerEmail ? (
        <ConfirmDialog
          open={confirmEmail}
          onOpenChange={setConfirmEmail}
          title={`Email a sign-in link to ${name}?`}
          description={
            <>
              We&apos;ll send it to <strong className="break-all text-foreground">{partnerEmail}</strong>, with their
              partner link and share. Check the address: whoever opens the link gets their partner page.
              {loginEmail || linkExpiresAt ? " Any earlier sign-in link stops working." : ""}
            </>
          }
          confirmLabel="Send the email"
          destructive={false}
          onConfirm={() => {
            setConfirmEmail(false);
            void send("POST", partnerEmail);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={`Remove ${name}'s login?`}
        description="Their account stops opening the partner page, and an unused sign-in link stops working. Their link, stores and earnings are not touched."
        confirmLabel="Remove login"
        destructive
        onConfirm={() => {
          setConfirmRemove(false);
          void send("DELETE");
        }}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
