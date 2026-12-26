"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { DashboardMeta, SourceKey } from "@/lib/dashboard-data";
import { askServer } from "./ask-server";
import { useReadClock } from "./dashboard-clock";

const SOURCES: readonly { key: SourceKey; label: string }[] = [
  { key: "gcal", label: "Calendar" },
  { key: "notion", label: "Notion" },
  { key: "todoist", label: "Todoist" },
];

/** What a request found out about one source. */
type SourceReport = {
  /** Why it failed, or null when it didn't. */
  error: string | null;
  /** Whether it also brought our copy of that source up to date. */
  synced: boolean;
};
type SourceReports = Partial<Record<SourceKey, SourceReport>>;

export type SourceStatus = {
  key: SourceKey;
  label: string;
  lastSyncAt: Date | null;
  error: string | null;
  retrying: boolean;
};

/** What a full sync came to, by the names that people know the sources by. */
export type SyncOutcome = {
  worked: string[];
  failed: { label: string; error: string }[];
};

type SyncStatusValue = {
  inFlight: boolean;
  sources: SourceStatus[];
  reconciledAt: DashboardMeta["reconciledAt"];
  beginSync: () => void;
  endSync: (reports?: SourceReports) => void;
  /** Sync everything now. Null when signed out, which has a notice of its own. */
  syncAll: () => Promise<SyncOutcome | null>;
  retrySource: (source: SourceKey) => Promise<void>;
};

const SyncStatusContext = createContext<SyncStatusValue | null>(null);

type FullSyncReply = Partial<Record<SourceKey, { ok?: boolean; error?: string }>>;

export function SyncStatusProvider({
  sources: loaded,
  reconciledAt,
  children,
}: {
  /** When each source was last synced, as far as the server knew when it drew the page. */
  sources: DashboardMeta["sources"];
  reconciledAt: DashboardMeta["reconciledAt"];
  children: ReactNode;
}) {
  const router = useRouter();
  const readClock = useReadClock();
  const [inFlightCount, setInFlightCount] = useState(0);
  const [errors, setErrors] = useState<Partial<Record<SourceKey, string>>>({});
  // A sync that finds nothing new doesn't redraw the page, so its time is noted
  // here. Going by the page alone, a quiet hour looked like an hour without sync.
  const [syncedAt, setSyncedAt] = useState<Partial<Record<SourceKey, Date>>>({});
  const [retrying, setRetrying] = useState<Partial<Record<SourceKey, boolean>>>({});

  const beginSync = useCallback(() => {
    setInFlightCount((n) => n + 1);
  }, []);

  const endSync = useCallback(
    (reports: SourceReports = {}) => {
      const now = readClock();
      const failed: typeof errors = {};
      const synced: typeof syncedAt = {};
      for (const { key } of SOURCES) {
        const report = reports[key];
        if (!report) continue;
        failed[key] = report.error ?? undefined;
        if (report.synced) synced[key] = now;
      }
      setInFlightCount((n) => Math.max(0, n - 1));
      setErrors((prev) => ({ ...prev, ...failed }));
      setSyncedAt((prev) => ({ ...prev, ...synced }));
    },
    [readClock],
  );

  const syncAll = useCallback(async (): Promise<SyncOutcome | null> => {
    beginSync();
    const { body, error, signedOut } = await askServer<FullSyncReply>("/api/sync/run");
    if (signedOut) {
      endSync();
      return null;
    }
    // Each source reports for itself. Without its report the whole request
    // failed, and the reason for that goes for all of them.
    const reports: SourceReports = {};
    const outcome: SyncOutcome = { worked: [], failed: [] };
    for (const { key, label } of SOURCES) {
      const result = body[key];
      const problem = result
        ? result.ok === false
          ? (result.error ?? "it didn't say why")
          : null
        : (error ?? "it didn't answer");
      reports[key] = { error: problem, synced: problem === null };
      if (problem === null) outcome.worked.push(label);
      else outcome.failed.push({ label, error: problem });
    }
    endSync(reports);
    if (outcome.worked.length > 0) router.refresh();
    return outcome;
  }, [router, beginSync, endSync]);

  const retrySource = useCallback(
    async (source: SourceKey) => {
      setRetrying((prev) => ({ ...prev, [source]: true }));
      if (source === "notion") {
        // Notion announces its changes and has no route of its own to pull from.
        await syncAll();
      } else {
        beginSync();
        const { error, signedOut } = await askServer(`/api/sync/${source}`);
        endSync(signedOut ? {} : { [source]: { error, synced: error === null } });
        if (error === null) router.refresh();
      }
      setRetrying((prev) => ({ ...prev, [source]: false }));
    },
    [router, syncAll, beginSync, endSync],
  );

  const value = useMemo<SyncStatusValue>(
    () => ({
      inFlight: inFlightCount > 0,
      sources: SOURCES.map(({ key, label }) => ({
        key,
        label,
        lastSyncAt: newest([loaded[key].lastSyncAt, syncedAt[key] ?? null]),
        error: errors[key] ?? null,
        retrying: retrying[key] ?? false,
      })),
      reconciledAt,
      beginSync,
      endSync,
      syncAll,
      retrySource,
    }),
    [
      inFlightCount,
      loaded,
      syncedAt,
      errors,
      retrying,
      reconciledAt,
      beginSync,
      endSync,
      syncAll,
      retrySource,
    ],
  );

  return <SyncStatusContext.Provider value={value}>{children}</SyncStatusContext.Provider>;
}

export function newest(dates: (Date | null)[]): Date | null {
  return dates.reduce((a, b) => (b && (!a || b > a) ? b : a), null);
}

export function useSyncStatus(): SyncStatusValue {
  const ctx = useContext(SyncStatusContext);
  if (!ctx) throw new Error("useSyncStatus must be used within a SyncStatusProvider");
  return ctx;
}
