"use client";

import type { Project } from "@/lib/dashboard-data";
import { notionPageUrl } from "@/lib/links";
import { EmptyState } from "./empty-state";
import { SectionCollapseControls } from "./section-collapse-controls";
import { SectionHeader } from "./section-header";
import { useSectionVisibility } from "./section-visibility-context";
import { useShowMore } from "./use-show-more";

/** How many show before "Show more" takes over. */
const LIMIT = 8;

export function LifeAreas({ areas }: { areas: Project[] }) {
  const { collapsed, hidden } = useSectionVisibility("life-areas");
  const { visible, button } = useShowMore(areas, LIMIT);
  if (hidden) return null;

  return (
    <section className="border-t border-border">
      <SectionHeader title="Life Areas" count={areas.length} sourceKey="notion">
        <SectionCollapseControls
          sectionId="life-areas"
          bodyId="life-areas-body"
          label="Life Areas"
        />
      </SectionHeader>

      {!collapsed && (
        <div id="life-areas-body">
          {areas.length === 0 ? (
            <EmptyState message="None marked in Notion." />
          ) : (
            <ul className="grid grid-cols-2 gap-x-4 gap-y-3 px-5 pb-4">
              {visible.map((a) => {
                const motto = a.keyNextStep || a.notes;
                return (
                  <li key={a.id} className="min-w-0">
                    <a
                      href={notionPageUrl(a.id)}
                      target="_blank"
                      rel="noreferrer"
                      title={`Open ${a.title} in Notion`}
                      className="tap-area block text-[14px] leading-[20px] font-medium break-words underline-offset-2 hover:underline"
                    >
                      <span className="line-clamp-2">{a.title}</span>
                    </a>
                    {motto && (
                      <p
                        title={motto}
                        className="mt-0.5 line-clamp-2 font-serif text-[12px] text-fg-muted italic"
                      >
                        {motto}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {button}
        </div>
      )}
    </section>
  );
}
