"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { dismissToast, showToast } from "./toasts";
import { jsonCodec, usePersistedState } from "./use-persisted-state";

const COLLAPSED_STORAGE_KEY = "personal-dashboard-section-collapsed";
const HIDDEN_STORAGE_KEY = "personal-dashboard-section-hidden";

export type CollapsibleSectionId = "next-3-days" | "life-areas";

type SectionMeta = { id: CollapsibleSectionId; label: string };

export const COLLAPSIBLE_SECTIONS: readonly SectionMeta[] = [
  { id: "next-3-days", label: "Next 3 Days" },
  { id: "life-areas", label: "Life Areas" },
];

type FlagMap = Partial<Record<CollapsibleSectionId, boolean>>;

const EMPTY_FLAGS: FlagMap = {};

type SectionVisibilityContextValue = {
  collapsed: FlagMap;
  hidden: FlagMap;
  setCollapsed: (id: CollapsibleSectionId, on: boolean) => void;
  hide: (id: CollapsibleSectionId) => void;
  unhide: (id: CollapsibleSectionId) => void;
  unhideAll: () => void;
};

const SectionVisibilityContext = createContext<SectionVisibilityContextValue | null>(null);

function isFlagMap(value: unknown): value is FlagMap {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).every(
    ([k, v]) => COLLAPSIBLE_SECTIONS.some((m) => m.id === k) && v === true,
  );
}

// Only `true` entries are persisted, so a cleared flag disappears rather than
// lingering as `false`.
const flagMapCodec = jsonCodec(isFlagMap);

const withFlag =
  (id: CollapsibleSectionId, on: boolean) =>
  (flags: FlagMap): FlagMap => {
    const next = { ...flags };
    if (on) next[id] = true;
    else delete next[id];
    return next;
  };

const toastIdOf = (id: CollapsibleSectionId) => `hidden:${id}`;

export function SectionVisibilityProvider({ children }: { children: ReactNode }) {
  const [collapsed, storeCollapsed] = usePersistedState<FlagMap>(
    COLLAPSED_STORAGE_KEY,
    EMPTY_FLAGS,
    flagMapCodec,
  );
  const [hidden, storeHidden] = usePersistedState<FlagMap>(
    HIDDEN_STORAGE_KEY,
    EMPTY_FLAGS,
    flagMapCodec,
  );

  const value = useMemo<SectionVisibilityContextValue>(() => {
    const unhide = (id: CollapsibleSectionId) => {
      storeHidden(withFlag(id, false));
      // What it says is no longer so.
      dismissToast(toastIdOf(id));
    };
    return {
      collapsed,
      hidden,
      setCollapsed: (id, on) => storeCollapsed(withFlag(id, on)),
      hide: (id) => {
        storeHidden(withFlag(id, true));
        const label = COLLAPSIBLE_SECTIONS.find((s) => s.id === id)?.label;
        showToast({
          id: toastIdOf(id),
          message: `${label} is hidden. The bottom of the page has a button to get it back.`,
          durationMs: 8_000,
          action: { label: "Undo", shortcut: "z", run: () => unhide(id) },
        });
      },
      unhide,
      unhideAll: () => COLLAPSIBLE_SECTIONS.forEach((s) => unhide(s.id)),
    };
  }, [collapsed, hidden, storeCollapsed, storeHidden]);

  return (
    <SectionVisibilityContext.Provider value={value}>
      {children}
    </SectionVisibilityContext.Provider>
  );
}

function useSectionVisibilityContext(): SectionVisibilityContextValue {
  const ctx = useContext(SectionVisibilityContext);
  if (!ctx) throw new Error("useSectionVisibility requires SectionVisibilityProvider");
  return ctx;
}

export function useSectionVisibility(id: CollapsibleSectionId) {
  const ctx = useSectionVisibilityContext();
  const collapsed = Boolean(ctx.collapsed[id]);
  return {
    collapsed,
    hidden: Boolean(ctx.hidden[id]),
    toggleCollapsed: () => ctx.setCollapsed(id, !collapsed),
    hide: () => ctx.hide(id),
  };
}

export function useHiddenSections() {
  const { hidden, unhide, unhideAll } = useSectionVisibilityContext();
  return { hiddenSections: COLLAPSIBLE_SECTIONS.filter((s) => hidden[s.id]), unhide, unhideAll };
}
