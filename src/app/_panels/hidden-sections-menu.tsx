"use client";

import { useHiddenSections } from "./section-visibility-context";
import { usePopover } from "./use-popover";

const ITEM =
  "w-full rounded px-2 py-1.5 text-left text-fg-muted transition-colors duration-150 ease-out hover:bg-bg hover:text-fg motion-reduce:duration-0 pointer-coarse:py-2.5";

export function HiddenSectionsMenu({ className }: { className?: string }) {
  const { hiddenSections, unhide, unhideAll } = useHiddenSections();
  const { open, setOpen, ref } = usePopover();

  if (hiddenSections.length === 0) return null;

  return (
    // On a phone the panel is as wide as the footer, above it. The button can be
    // at either end of that, with no room for a panel of its own.
    <div ref={ref} className="inline-flex sm:relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={className}
      >
        {hiddenSections.length} hidden
      </button>
      {open && (
        <div className="absolute inset-x-5 bottom-full z-10 mb-2 rounded-md border border-border bg-bg-elevated p-1 text-[12px] shadow-md sm:inset-x-auto sm:left-0 sm:min-w-[180px]">
          {hiddenSections.map((s) => (
            <button key={s.id} type="button" onClick={() => unhide(s.id)} className={ITEM}>
              Show {s.label}
            </button>
          ))}
          {hiddenSections.length > 1 && (
            <button
              type="button"
              onClick={unhideAll}
              className={`${ITEM} mt-1 border-t border-border`}
            >
              Show all
            </button>
          )}
        </div>
      )}
    </div>
  );
}
