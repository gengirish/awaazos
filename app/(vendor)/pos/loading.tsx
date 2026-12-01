import { PageSkeleton } from "@/components/shell/PageSkeleton";

/**
 * Shown inside the app shell while this page loads; the navigation stays put.
 * One boundary per section, never one around the whole shell: a page under a
 * loading boundary is streamed, so its notFound() answers 200 (see
 * lib/__tests__/vendor-not-found-status.test.ts).
 */
export default function Loading() {
  return <PageSkeleton />;
}
