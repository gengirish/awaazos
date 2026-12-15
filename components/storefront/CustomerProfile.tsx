"use client";

import { Loader2, LogOut, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { ADDRESS_LINE_MAX, LANDMARK_MAX, LOCALITY_MAX } from "@/lib/delivery-address";
import { formatIndianMobile, normaliseIndianMobile } from "@/lib/phone";


export type CustomerProfileProps = {
  email: string;
  name: string | null;
  phone: string | null;
  savedAddress: string | null;
  savedLocality: string | null;
  savedLandmark: string | null;
  savedPincode: string | null;
};

/** Signed-in buyer's own details. Saved to their Customer row only. */
export function CustomerProfile(props: CustomerProfileProps) {
  const router = useRouter();
  const [name, setName] = useState(props.name ?? "");
  const [phone, setPhone] = useState(formatIndianMobile(props.phone));
  const [address, setAddress] = useState(props.savedAddress ?? "");
  const [locality, setLocality] = useState(props.savedLocality ?? "");
  const [landmark, setLandmark] = useState(props.savedLandmark ?? "");
  const [pincode, setPincode] = useState(props.savedPincode ?? "");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setStatus(null);
    setSaving(true);
    try {
      const res = await fetch("/api/s/customer/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          phone: normaliseIndianMobile(phone),
          savedAddress: address,
          savedLocality: locality,
          savedLandmark: landmark,
          savedPincode: pincode,
        }),
      });
      if (res.ok) {
        setStatus({ kind: "ok", text: "Saved." });
        router.refresh();
      } else if (res.status === 400) {
        const json = (await res.json().catch(() => null)) as { issues?: { message?: string }[] } | null;
        setStatus({ kind: "error", text: json?.issues?.[0]?.message ?? "Please check your details." });
      } else if (res.status === 401) {
        setStatus({ kind: "error", text: "You've been signed out. Please sign in again." });
        router.refresh();
      } else {
        setStatus({ kind: "error", text: "Couldn't save. Please try again." });
      }
    } catch {
      setStatus({ kind: "error", text: "Couldn't connect — check your connection and try again." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} noValidate className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Signed in as <span className="font-semibold text-foreground">{props.email}</span>
      </p>

      <div className="space-y-2">
        <Label htmlFor="profile-name">Name</Label>
        <Input
          id="profile-name"
          name="name"
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          className="h-11"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="profile-phone">Mobile number</Label>
        <div className="flex items-center gap-2">
          <span
            className="inline-flex h-11 items-center rounded-md border border-input bg-muted px-3 font-mono text-sm text-muted-foreground"
            aria-hidden="true"
          >
            +91
          </span>
          <Input
            id="profile-phone"
            name="tel-national"
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            placeholder="98765 43210"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            maxLength={16}
            className="h-11"
          />
        </div>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Delivery address</legend>
        <div className="space-y-2">
          <Label htmlFor="profile-address">House or flat, building, street</Label>
          <textarea
            id="profile-address"
            name="street-address"
            autoComplete="street-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            maxLength={ADDRESS_LINE_MAX}
            rows={2}
            className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="profile-locality">Area or locality</Label>
          <Input
            id="profile-locality"
            name="address-level3"
            autoComplete="address-level3"
            value={locality}
            onChange={(e) => setLocality(e.target.value)}
            maxLength={LOCALITY_MAX}
            className="h-11"
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_9rem]">
          <div className="space-y-2">
            <Label htmlFor="profile-landmark">Landmark (optional)</Label>
            <Input
              id="profile-landmark"
              name="landmark"
              value={landmark}
              onChange={(e) => setLandmark(e.target.value)}
              maxLength={LANDMARK_MAX}
              className="h-11"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="profile-pincode">Pincode (optional)</Label>
            <Input
              id="profile-pincode"
              name="postal-code"
              autoCorrect="off"
              spellCheck={false}
              inputMode="numeric"
              autoComplete="postal-code"
              value={pincode}
              onChange={(e) => setPincode(e.target.value)}
              maxLength={7}
              className="h-11 font-mono"
            />
          </div>
        </div>
      </fieldset>

      <div aria-live="polite" className="min-h-5">
        {status ? (
          <p
            role={status.kind === "error" ? "alert" : undefined}
            className={status.kind === "error" ? "text-sm font-medium text-destructive" : "text-sm font-medium text-green-700"}
          >
            {status.text}
          </p>
        ) : null}
      </div>

      <button
        type="submit"
        disabled={saving}
        aria-busy={saving}
        className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
      >
        {saving ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
        Save details
      </button>
    </form>
  );
}

/**
 * Signs the buyer out of the storefront (deletes the awz_cust session) and
 * refreshes so the header and prefill reflect it. `pill` matches the store
 * header's "Hi, … · My orders" chip; `button` is the account-page style.
 */
export function CustomerSignOut({ variant = "button" }: { variant?: "button" | "pill" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function signOut() {
    if (busy) return;
    setBusy(true);
    try {
      await fetch("/api/s/customer/logout", { method: "POST" });
    } catch {
      /* cookie may survive a network failure; refresh shows the truth */
    }
    router.refresh();
    setBusy(false);
  }

  return (
    <button
      type="button"
      onClick={signOut}
      disabled={busy}
      aria-busy={busy}
      className={
        variant === "pill"
          ? "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-background/90 px-3.5 text-xs font-semibold text-foreground shadow-xs transition-colors hover:border-primary/50 hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
          : "inline-flex min-h-11 items-center gap-2 rounded-xl border border-border bg-background px-4 text-sm font-semibold text-foreground hover:border-primary/40 hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
      }
    >
      <LogOut className="h-4 w-4" aria-hidden="true" />
      Sign out
    </button>
  );
}

/**
 * "Delete my account" for a signed-in buyer (DELETE /api/s/customer/profile).
 * Deletes the sign-in and saved details for every store; orders already placed
 * stay with each store, details included (the route's header says why). On
 * success it reloads the account page signed out, with `?deleted=1` so the page
 * can say it worked.
 */
export function CustomerDeleteAccount({ accountPath, brandName }: { accountPath: string; brandName: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/s/customer/profile", { method: "DELETE" });
      if (res.ok || res.status === 401) {
        // 401: already gone (another tab). Either way the page should show signed out.
        router.replace(`${accountPath}?deleted=1`);
        router.refresh();
        return;
      }
      setError(
        res.status === 429
          ? "Too many tries. Please wait a while and try again."
          : "Couldn't delete your account. Please try again.",
      );
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    }
    setBusy(false);
  }

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={busy}
        aria-busy={busy}
        className="inline-flex min-h-11 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-destructive hover:bg-destructive/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-destructive focus-visible:ring-offset-2 disabled:opacity-60"
      >
        {busy ? (
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        ) : (
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        )}
        {busy ? "Deleting…" : "Delete my account"}
      </button>
      {error ? (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      ) : null}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Delete your account?"
        description={`This deletes your sign-in and saved details for every store on ${brandName}. Orders you have already placed stay with the store you ordered from, with the name, phone number and address you gave. To have those removed, ask that store.`}
        confirmLabel="Delete account"
        onConfirm={remove}
      />
    </div>
  );
}
