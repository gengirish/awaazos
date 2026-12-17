/**
 * What a seller agrees to when they get an account, kept as two separate things (DPDP Act s. 6,
 * Rules r. 3): the Terms (with 18+ and responsibility for what they sell), and our use of their
 * own details. Each has its own tick on sign-up and when keeping a /try store, and its own line
 * under the button on a claim link (components/legal/SellerConsent.tsx). Both are required: the
 * details are what the account runs on, so nothing optional is tied to either. When and to which
 * versions is recorded by lib/legal-version.ts.
 *
 * Pure and client-safe.
 */

/** The Terms tick left unticked: form error and the API's 400 message. */
export const TERMS_REQUIRED_MESSAGE = "Tick the first box: you’re 18 or older and agree to the Terms.";

/** The details tick left unticked. */
export const DETAILS_REQUIRED_MESSAGE = "Tick the second box: we need your details to run your account and store.";
