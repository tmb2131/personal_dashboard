import { SectionSkeleton } from "./_panels/section-skeleton";

/** The outline of the page while its data is on the way. Laid out like the real one. */
export default function DashboardLoading() {
  return (
    <main className="flex min-h-dvh flex-col overflow-x-clip" aria-busy="true">
      <header className="flex items-center gap-4 px-5 pt-5 pb-4 sm:px-8 sm:pt-6 sm:pb-5">
        <Bone className="h-7 w-32" />
        <Bone className="h-6 w-24" />
        <span className="ml-auto flex items-center gap-2">
          <Bone className="h-7 w-7 rounded-md" />
          <Bone className="h-7 w-7 rounded-md" />
          <Bone className="h-3 w-16" />
        </span>
      </header>
      <div className="flex gap-1 overflow-hidden border-y border-border px-5 py-2 sm:px-8 pointer-coarse:gap-1.5">
        {["w-20", "w-14", "w-18", "w-16", "w-20", "w-12"].map((width, i) => (
          <Bone key={i} className={`h-[26px] shrink-0 rounded-full pointer-coarse:h-9 ${width}`} />
        ))}
      </div>
      <section className="px-5 pt-6 pb-5 sm:px-8">
        <Bone className="mb-4 h-3 w-24" />
        <div className="grid gap-3 md:grid-cols-3">
          <Bone className="h-28 rounded-md" />
          <Bone className="hidden h-28 rounded-md md:block" />
          <Bone className="hidden h-28 rounded-md md:block" />
        </div>
      </section>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-x-6 sm:px-3 lg:grid-cols-[clamp(280px,26%,340px)_minmax(0,1fr)_clamp(280px,27%,360px)]">
        <div className="min-w-0">
          <SectionSkeleton lines={4} />
          <SectionSkeleton lines={3} />
        </div>
        <div className="min-w-0">
          <SectionSkeleton lines={6} />
        </div>
        <div className="min-w-0">
          <SectionSkeleton lines={4} />
        </div>
      </div>
    </main>
  );
}

function Bone({ className }: { className: string }) {
  return <span className={`block rounded bg-pill-bg motion-safe:animate-pulse ${className}`} />;
}
