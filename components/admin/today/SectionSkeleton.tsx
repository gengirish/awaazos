import { cn } from "@/lib/utils";

const BLOCK = "rounded-xl bg-muted motion-safe:animate-pulse";

export function SectionSkeleton({ title, variant, count }: { title: string; variant: "cards" | "strip" | "rows"; count: number }) {
  const id = `skeleton-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const cells = Array.from({ length: count }, (_, i) => i);
  return (
    <section aria-busy="true" aria-labelledby={id}>
      <h2 id={id} className={cn("font-display text-xl font-bold text-foreground", variant === "strip" ? "sr-only" : "mb-3")}>
        {title}
      </h2>
      <p className="sr-only">Loading {title}…</p>
      {variant === "cards" ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {cells.map((i) => (
            <div key={i} className={cn(BLOCK, "h-[150px]")} />
          ))}
        </div>
      ) : variant === "strip" ? (
        <div className="grid h-auto gap-px overflow-hidden rounded-xl sm:grid-cols-2 lg:grid-cols-5">
          {cells.map((i) => (
            <div key={i} className={cn(BLOCK, "h-[110px] rounded-none")} />
          ))}
        </div>
      ) : (
        <div className="space-y-2 rounded-xl border bg-card p-3">
          {cells.map((i) => (
            <div key={i} className={cn(BLOCK, "h-11")} />
          ))}
        </div>
      )}
    </section>
  );
}
