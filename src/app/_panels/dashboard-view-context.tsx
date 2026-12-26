"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { usePersistedState, wordCodec } from "./use-persisted-state";

const STORAGE_KEY = "dashboard-active-view";

export const VIEWS = [
  { id: "dashboard", label: "Dashboard" },
  { id: "today", label: "Today" },
  { id: "upcoming", label: "Upcoming" },
  { id: "projects", label: "Projects" },
  { id: "categories", label: "Categories" },
  { id: "trips", label: "Trips" },
] as const;

export type ViewId = (typeof VIEWS)[number]["id"];

const viewCodec = wordCodec<ViewId>(VIEWS.map((v) => v.id));

type DashboardViewContextValue = {
  activeView: ViewId;
  setActiveView: (view: ViewId) => void;
};

const DashboardViewContext = createContext<DashboardViewContextValue | null>(null);

export function DashboardViewProvider({ children }: { children: ReactNode }) {
  const [activeView, setActiveView] = usePersistedState<ViewId>(
    STORAGE_KEY,
    "dashboard",
    viewCodec,
  );
  const value = useMemo(() => ({ activeView, setActiveView }), [activeView, setActiveView]);

  return (
    <DashboardViewContext.Provider value={value}>
      {children}
    </DashboardViewContext.Provider>
  );
}

export function useDashboardView(): DashboardViewContextValue {
  const ctx = useContext(DashboardViewContext);
  if (!ctx) {
    throw new Error("useDashboardView must be used within a DashboardViewProvider");
  }
  return ctx;
}
