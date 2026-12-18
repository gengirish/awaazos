import Link from "next/link";

import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { AFFILIATE_LOGIN_LINK_DAYS, plausiblePartnerLinkToken } from "@/lib/affiliate";
import { auth } from "@/lib/auth";
import { BRAND_NAME } from "@/lib/brand";
import { loadPartnerLoginLink } from "@/lib/partner-login-server";

import { PartnerInviteForm } from "./_components/PartnerInviteForm";

export const dynamic = "force-dynamic";
export const metadata = { title: `Your ${BRAND_NAME} partner page`, robots: { index: false, follow: false } };

const LINK_CLASS = "inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline";

/**
 * /partner-invite/<token>: a partner's single-use sign-in link (lib/affiliate.ts
 * rule 10). Public; the token is the whole credential. Signed in, one tap links
 * the account; signed out, they create an account here or sign in and come back.
 * Unknown, used and expired links look the same.
 */
export default async function PartnerInvitePage(props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params;
  const link = plausiblePartnerLinkToken(token) ? await loadPartnerLoginLink(token) : null;
  const session = link ? await auth() : null;
  const signedInEmail = session?.user?.email?.toLowerCase() ?? null;

  let body: React.ReactNode;
  if (!link) {
    body = (
      <Card>
        <CardHeader>
          <h1 className="text-2xl font-semibold leading-none tracking-tight">Invalid or expired link</h1>
          <CardDescription>
            This link has already been used or has expired. Links work once, for {AFFILIATE_LOGIN_LINK_DAYS} days.
            Ask us for a new one. Already set up? Sign in to see your partner page.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/sign-in?callbackUrl=%2Fpartner" className={LINK_CLASS}>
            Go to sign in
          </Link>
        </CardContent>
      </Card>
    );
  } else if (signedInEmail) {
    body = <PartnerInviteForm mode="accept" token={token} partnerName={link.partnerName} email={signedInEmail} />;
  } else {
    body = <PartnerInviteForm mode="create" token={token} partnerName={link.partnerName} />;
  }

  return (
    <main id="main" className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-4 px-4 py-12">
      {body}
    </main>
  );
}
