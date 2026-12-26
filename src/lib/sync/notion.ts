import { Client, isFullPage, type PageObjectResponse } from "@notionhq/client";
import { db, notionPageColumns, schema } from "@/lib/db";
import { inBatches, incoming, incomingDiffers, takeIncoming } from "@/lib/db/upsert";
import { and, eq, inArray, lt, lte, sql } from "drizzle-orm";
import {
  formatDateOnlyLocal,
  parseDateOnlyLocalStrict,
  parseDateTimeLocal,
} from "@/lib/date-utils";
import { todoistDueHasTime, type TodoistDueLike } from "@/lib/todoist-due";
import { logAudit } from "@/lib/sync/audit";
import { isNotionObjectNotFound, selectVanishedPageIds } from "@/lib/sync/link-sync-rules";
import {
  notionStatusFromTodoist,
  PRIORITY_TODOIST_TO_NOTION,
  type NotionPage,
  type TodoistTask,
} from "@/lib/sync/mappings";

const TODOS_DS = process.env.NOTION_TODOS_DATA_SOURCE_ID!;
const CATEGORIES_DS = process.env.NOTION_CATEGORIES_DATA_SOURCE_ID!;

let _client: Client | null = null;
function client() {
  if (!_client) _client = new Client({ auth: process.env.NOTION_TOKEN });
  return _client;
}

type AnyProp = Record<string, unknown>;

// Notion properties are wrapped in { type, [type]: ... }. These helpers
// reach inside the wrapper rather than assuming a property name, since the
// title property in particular is named differently per database (e.g.
// "Task name" on To-Dos, "Name" on Categories).

type Prop = { type?: string; [k: string]: unknown };

function readTitle(properties: AnyProp): string {
  for (const key in properties) {
    const v = properties[key] as Prop;
    if (v?.type === "title" && Array.isArray(v.title)) {
      return (v.title as { plain_text?: string }[])
        .map((r) => r.plain_text ?? "")
        .join("");
    }
  }
  return "";
}

function readSelect(p: AnyProp, key: string): string | null {
  const v = (p?.[key] as { select?: { name?: string } } | undefined)?.select;
  return v?.name ?? null;
}
function readStatus(p: AnyProp, key: string): string | null {
  const v = (p?.[key] as { status?: { name?: string } } | undefined)?.status;
  return v?.name ?? null;
}
function readCheckbox(p: AnyProp, key: string): boolean {
  return Boolean((p?.[key] as { checkbox?: boolean } | undefined)?.checkbox);
}
function readDate(p: AnyProp, key: string) {
  const v = (p?.[key] as { date?: { start?: string; end?: string } } | undefined)
    ?.date;
  if (!v?.start) return { start: null, end: null, isDatetime: false };
  const isDatetime = v.start.includes("T");
  return {
    start: v.start ? (isDatetime ? new Date(v.start) : parseDateOnlyLocalStrict(v.start)) : null,
    end: v.end ? (v.end.includes("T") ? new Date(v.end) : parseDateOnlyLocalStrict(v.end)) : null,
    isDatetime,
  };
}
function readRelationFirst(p: AnyProp, key: string): string | null {
  const v = (p?.[key] as { relation?: { id: string }[] } | undefined)?.relation;
  return v?.[0]?.id ?? null;
}
function readText(p: AnyProp, key: string): string | null {
  const v = (p?.[key] as { rich_text?: { plain_text?: string }[] } | undefined)
    ?.rich_text;
  if (!Array.isArray(v)) return null;
  const s = v.map((r) => r.plain_text ?? "").join("");
  return s || null;
}

/**
 * The options the app knows, for each property it reads them from. They are
 * Postgres enums, so storing any other name fails.
 */
const KNOWN_OPTIONS = {
  Status: schema.notionStatus.enumValues,
  Priority: schema.notionPriority.enumValues,
  Focus: schema.notionFocus.enumValues,
  "Trip Status": schema.notionTripStatus.enumValues,
} as const;
type OptionProperty = keyof typeof KNOWN_OPTIONS;
type OptionOf<K extends OptionProperty> = (typeof KNOWN_OPTIONS)[K][number];

function readOptionName(p: AnyProp, key: OptionProperty): string | null {
  return key === "Status" || key === "Trip Status" ? readStatus(p, key) : readSelect(p, key);
}

/**
 * The chosen option, or `null` for one the app has never heard of. Somebody can
 * add an option in Notion at any time ("Blocked", say). That must not stop every
 * other page from syncing, nor get overwritten because the app can't name it.
 */
function readOption<K extends OptionProperty>(p: AnyProp, key: K): OptionOf<K> | null {
  const name = readOptionName(p, key);
  return (KNOWN_OPTIONS[key] as readonly string[]).includes(name ?? "")
    ? (name as OptionOf<K>)
    : null;
}

/** Where a page has an option that `readOption` leaves out. */
function unreadableOptions(properties: AnyProp): OptionProperty[] {
  return (Object.keys(KNOWN_OPTIONS) as OptionProperty[]).filter(
    (key) => readOptionName(properties, key) && !readOption(properties, key),
  );
}

/** "Status: Blocked", for each of those on these pages. */
function unknownOptions(pages: { properties: AnyProp }[]): string[] {
  const names = pages.flatMap(({ properties }) =>
    unreadableOptions(properties).map((key) => `${key}: ${readOptionName(properties, key)}`),
  );
  return [...new Set(names)].sort();
}

async function reportUnknownOptions(pages: { properties: AnyProp }[]) {
  const options = unknownOptions(pages);
  if (options.length) {
    await logAudit({ source: "notion-sync", op: "unknown_options", payload: { options } });
  }
}

/** The columns that the sync can't do without, and what is in them. */
const NEEDED_COLUMNS = {
  Status: "status",
  Date: "date",
  Priority: "select",
  "Parent task": "relation",
} as const;

/**
 * Renaming or removing a column in Notion takes it off every page. That looks as if
 * somebody had cleared it everywhere, and the sync would do the same in Todoist. So
 * without one of these, read nothing at all.
 */
function assertColumns(properties: AnyProp) {
  for (const [name, type] of Object.entries(NEEDED_COLUMNS)) {
    if ((properties[name] as Prop | undefined)?.type === type) continue;
    throw new Error(`The To-Dos in Notion have no "${name}" column any more (type: ${type})`);
  }
}

export type NotionTodoRowInput = {
  id: string;
  archived: boolean;
  properties: AnyProp;
  raw: unknown;
} & { syncedAt?: Date };

/** Map a To-Dos data-source row or retrieved page into a DB insert shape. */
export function mapTodoPageRow(p: NotionTodoRowInput, syncedAt: Date) {
  const props = p.properties;
  assertColumns(props);
  const date = readDate(props, "Date");
  return {
    id: p.id,
    categoryId: readRelationFirst(props, "Category"),
    title: readTitle(props) || "(untitled)",
    status: readOption(props, "Status"),
    dateStart: date.start,
    dateEnd: date.end,
    dateIsDatetime: date.isDatetime,
    priority: readOption(props, "Priority"),
    focus: readOption(props, "Focus"),
    tripStatus: readOption(props, "Trip Status"),
    parentId: readRelationFirst(props, "Parent task"),
    keyNextStep: readText(props, "Key Next Step"),
    nextSteps: readText(props, "Next Steps"),
    notes: readText(props, "Notes"),
    archived: p.archived || readCheckbox(props, "Archived"),
    ignore: readCheckbox(props, "Ignore"),
    raw: p.raw,
    updatedAt: syncedAt,
    lastSyncedAt: syncedAt,
  };
}

function mapCategoryRow(
  c: { id: string; archived: boolean; properties: AnyProp; raw?: unknown },
  syncedAt: Date,
) {
  return {
    id: c.id,
    title: readTitle(c.properties) || "(untitled)",
    archived: c.archived,
    raw: (c.raw ?? c) as unknown,
    updatedAt: syncedAt,
    lastSyncedAt: syncedAt,
  };
}

type PageRow = ReturnType<typeof mapTodoPageRow>;

const pages = schema.notionPages;
const categories = schema.notionCategories;

/** Which part of a row holds which option. */
const OPTION_FIELDS = {
  Status: "status",
  Priority: "priority",
  Focus: "focus",
  "Trip Status": "tripStatus",
} as const satisfies Record<OptionProperty, keyof PageRow>;

/** What Notion offers to choose from in a column, if it says so. */
function offeredIn(column: Prop | undefined): string[] | undefined {
  const { options } = (column?.[column.type ?? ""] ?? {}) as { options?: { name: string }[] };
  return options?.map((option) => option.name);
}

/**
 * Somebody can rename an option in Notion, from "Done" to "Complete" say. The app
 * can't read the new name, but the pages are what they were, so their rows go on
 * saying so. Otherwise all finished tasks would look like ones that were opened again,
 * and the sync would open them in Todoist too.
 */
async function keepRenamedOptions(rows: PageRow[]): Promise<PageRow[]> {
  const unreadable = new Map(
    rows.map((row) => [
      row.id,
      unreadableOptions((row.raw as { properties: AnyProp }).properties),
    ]),
  );
  const ids = [...unreadable].flatMap(([id, options]) => (options.length ? [id] : []));
  if (!ids.length) return rows;

  const { properties } = await retrieveTodosDataSource();
  const isGone = (option: OptionProperty, name: string) =>
    offeredIn(properties[option])?.includes(name) === false;
  const stored = await db
    .select({
      id: pages.id,
      status: pages.status,
      priority: pages.priority,
      focus: pages.focus,
      tripStatus: pages.tripStatus,
    })
    .from(pages)
    .where(inArray(pages.id, ids));
  const storedById = new Map(stored.map((row) => [row.id, row]));

  return rows.map((row) => {
    const kept = unreadable.get(row.id)!.flatMap((option) => {
      const field = OPTION_FIELDS[option];
      const name = storedById.get(row.id)?.[field];
      return name && isGone(option, name) ? [[field, name]] : [];
    });
    return { ...row, ...Object.fromEntries(kept) };
  });
}

/** What a to-do page says. The rest of its row is about the sync. */
const PAGE_CONTENT = {
  categoryId: pages.categoryId,
  title: pages.title,
  status: pages.status,
  dateStart: pages.dateStart,
  dateEnd: pages.dateEnd,
  dateIsDatetime: pages.dateIsDatetime,
  priority: pages.priority,
  focus: pages.focus,
  tripStatus: pages.tripStatus,
  parentId: pages.parentId,
  keyNextStep: pages.keyNextStep,
  nextSteps: pages.nextSteps,
  notes: pages.notes,
  archived: pages.archived,
  ignore: pages.ignore,
};
const CATEGORY_CONTENT = { title: categories.title, archived: categories.archived };

/**
 * `updatedAt` stays put when a page still says the same. Reconcile lets the newer
 * side of a pair win and open tabs refresh when it moves, so it has to follow
 * edits, not reads. `lastSyncedAt` is the one that follows reads.
 *
 * `readAt` is when the pages were asked for. A row stored after that came from a
 * webhook that overtook this read, and what it holds is newer.
 *
 * Resolves with the ids of the pages that are new, or say something else now. The
 * others aren't mentioned: there are more of them every week, and what the database
 * sends back counts (see `notionPageColumns`).
 */
async function upsertPages(rows: PageRow[], readAt: Date): Promise<string[]> {
  const changed: string[] = [];
  for (const batch of inBatches(await keepRenamedOptions(rows))) {
    const written = await db
      .insert(pages)
      .values(batch)
      .onConflictDoUpdate({
        target: pages.id,
        set: takeIncoming({
          ...PAGE_CONTENT,
          raw: pages.raw,
          updatedAt: pages.updatedAt,
          lastSyncedAt: pages.lastSyncedAt,
        }),
        setWhere: and(incomingDiffers(PAGE_CONTENT), lte(pages.lastSyncedAt, readAt)),
      })
      .returning({ id: pages.id });
    changed.push(...written.map((row) => row.id));
    if (written.length === batch.length) continue;

    await db
      .update(pages)
      .set({ lastSyncedAt: batch[0].lastSyncedAt })
      .where(
        and(
          inArray(
            pages.id,
            batch.map((row) => row.id),
          ),
          lte(pages.lastSyncedAt, readAt),
        ),
      );
  }
  return changed;
}

/** The same for categories, of which there are only ever a few. */
async function upsertCategories(rows: ReturnType<typeof mapCategoryRow>[], readAt: Date) {
  if (!rows.length) return;
  await db
    .insert(categories)
    .values(rows)
    .onConflictDoUpdate({
      target: categories.id,
      set: {
        ...takeIncoming({
          ...CATEGORY_CONTENT,
          raw: categories.raw,
          lastSyncedAt: categories.lastSyncedAt,
        }),
        updatedAt: sql`CASE WHEN ${incomingDiffers(CATEGORY_CONTENT)} THEN ${incoming(categories.updatedAt)} ELSE ${categories.updatedAt} END`,
      },
      setWhere: lte(categories.lastSyncedAt, readAt),
    });
}

/** Notion ids come with and without dashes. */
const plainId = (id: string) => id.replaceAll("-", "").toLowerCase();

/**
 * Which of the two databases a page is in, or `null` for one that is somewhere
 * else. The integration can see such pages too, and Notion reports on them.
 */
function databaseOf(page: PageObjectResponse): "todos" | "categories" | null {
  if (page.parent.type !== "data_source_id") return null;
  const parent = plainId(page.parent.data_source_id);
  if (parent === plainId(TODOS_DS)) return "todos";
  if (parent === plainId(CATEGORIES_DS)) return "categories";
  return null;
}

type DataSourceQueryResp = {
  results: { id: string; archived: boolean; properties: AnyProp }[];
  next_cursor: string | null;
  has_more: boolean;
};

async function queryAll(dataSourceId: string): Promise<DataSourceQueryResp["results"]> {
  const out: DataSourceQueryResp["results"] = [];
  let cursor: string | undefined = undefined;
  // The Notion JS SDK exposes data sources at client.dataSources.query as of API 2025-09-03.
  // Cast is only needed because TS types lag the SDK; runtime call is correct.
  const c = client() as unknown as {
    dataSources: { query: (args: unknown) => Promise<DataSourceQueryResp> };
  };
  do {
    const resp: DataSourceQueryResp = await c.dataSources.query({
      data_source_id: dataSourceId,
      start_cursor: cursor,
      page_size: 100,
    });
    out.push(...resp.results);
    cursor = resp.next_cursor ?? undefined;
    if (!resp.has_more) break;
  } while (cursor);
  return out;
}

/** Store a page that was read on its own. Returns which database it is in, if any. */
async function storePage(page: PageObjectResponse, readAt: Date) {
  const database = databaseOf(page);
  const read = {
    id: page.id,
    archived: page.in_trash || page.archived,
    properties: page.properties as AnyProp,
    raw: page,
  };
  if (database === "todos") {
    await upsertPages([mapTodoPageRow(read, new Date())], readAt);
    await reportUnknownOptions([read]);
  } else if (database === "categories") {
    await upsertCategories([mapCategoryRow(read, new Date())], readAt);
  }
  return database;
}

/**
 * Cached rows a full sync did not see are only checked once they have been
 * missing this long, so a page created moments ago and not yet in the query
 * results is left alone.
 */
const VANISHED_GRACE_MS = 5 * 60 * 1000;
/** One `pages.retrieve` each; the rest wait for the next full sync. */
const VANISHED_CHECKS_PER_SYNC = 10;

/**
 * Record that these pages have left the two databases: deleted, moved elsewhere,
 * or no longer shared with the integration. They become archived rows, which is
 * how the app already reads "removed in Notion": hidden from the dashboard, and
 * their Todoist mirrors closed by the next mirror pass.
 */
export async function markNotionPagesGone(pageIds: string[]) {
  if (!pageIds.length) return;
  const now = new Date();
  const archived = { archived: true, updatedAt: now, lastSyncedAt: now };
  await db.update(pages).set(archived).where(inArray(pages.id, pageIds));
  await db.update(categories).set(archived).where(inArray(categories.id, pageIds));
}

type VanishCandidate = { id: string; archived: boolean; lastSyncedAt: Date };

/**
 * Confirm with Notion which unseen cached rows are really gone, and archive
 * those. See `selectVanishedPageIds` for why absence alone is not enough. A page
 * that is still in one of the two databases is stored again, which sends it to
 * the back of the queue; any error other than "not found" proves nothing, so that
 * row waits for the next sync.
 */
async function archiveVanishedPages(
  cached: VanishCandidate[],
  seenIds: Set<string>,
  syncedBefore: Date,
): Promise<string[]> {
  const candidates = selectVanishedPageIds({
    cached,
    seenIds,
    syncedBefore,
    limit: VANISHED_CHECKS_PER_SYNC,
  });
  const gone: string[] = [];
  for (const pageId of candidates) {
    try {
      const readAt = new Date();
      const page = await client().pages.retrieve({ page_id: pageId });
      if (!isFullPage(page)) continue;
      if (page.in_trash || !(await storePage(page, readAt))) gone.push(pageId);
    } catch (e) {
      if (isNotionObjectNotFound(e)) gone.push(pageId);
    }
  }
  if (gone.length) {
    await markNotionPagesGone(gone);
    await logAudit({ source: "notion-sync", op: "pages_gone", payload: { pageIds: gone } });
  }
  return gone;
}

export type SyncNotionResult = {
  categories: number;
  todos: number;
  /** How many pages turned out to have been deleted. */
  gone: number;
  /**
   * The pages that are new, say something else than before, or are gone. Each change
   * is named once: the next pull finds nothing new about it.
   */
  changedPageIds: string[];
};

export async function syncNotion(): Promise<SyncNotionResult> {
  const syncStartedAt = new Date();
  const [todoPages, categoryPages] = await Promise.all([
    queryAll(TODOS_DS),
    queryAll(CATEGORIES_DS),
  ]);

  const now = new Date();
  await upsertCategories(
    categoryPages.map((c) => mapCategoryRow({ ...c, raw: c }, now)),
    syncStartedAt,
  );
  const changedPageIds = await upsertPages(
    todoPages.map((p) => mapTodoPageRow({ ...p, raw: p }, now)),
    syncStartedAt,
  );
  await reportUnknownOptions(todoPages);

  // Housekeeping on top of a sync that already succeeded, so a failure here is
  // logged rather than failing the sync. An empty answer is more likely a fault
  // than an empty database, so it is no reason to go looking.
  let gone: string[] = [];
  try {
    const syncedBefore = new Date(syncStartedAt.getTime() - VANISHED_GRACE_MS);
    const [cachedPages, cachedCategories] = await Promise.all([
      todoPages.length
        ? db
            .select({ id: pages.id, archived: pages.archived, lastSyncedAt: pages.lastSyncedAt })
            .from(pages)
            .where(and(eq(pages.archived, false), lt(pages.lastSyncedAt, syncedBefore)))
        : [],
      categoryPages.length
        ? db
            .select({
              id: categories.id,
              archived: categories.archived,
              lastSyncedAt: categories.lastSyncedAt,
            })
            .from(categories)
            .where(and(eq(categories.archived, false), lt(categories.lastSyncedAt, syncedBefore)))
        : [],
    ]);
    gone = await archiveVanishedPages(
      [...cachedPages, ...cachedCategories],
      new Set([...todoPages, ...categoryPages].map((page) => page.id)),
      syncedBefore,
    );
  } catch (e) {
    await logAudit({ source: "notion-sync", op: "pages_gone_error", error: (e as Error).message });
  }

  await db
    .insert(schema.syncState)
    .values({
      source: "notion",
      lastFullSyncAt: now,
    })
    .onConflictDoUpdate({
      target: schema.syncState.source,
      set: { lastFullSyncAt: now },
    });

  return {
    categories: categoryPages.length,
    todos: todoPages.length,
    gone: gone.length,
    changedPageIds: [...changedPageIds, ...gone],
  };
}

/**
 * Whether a failure means that this one page has gone.
 *
 * Notion says "not found" about every page once the database is out of the
 * integration's reach, which moving it elsewhere in Notion can do. The pages are all
 * still there then, and their Todoist tasks must not be closed. So ask about the
 * database as well.
 */
export async function isPageGone(error: unknown): Promise<boolean> {
  if (!isNotionObjectNotFound(error)) return false;
  return retrieveTodosDataSource().then(
    () => true,
    () => false,
  );
}

/** Read these pages from Notion and store the ones that are tasks or categories. */
export async function syncNotionEntitiesByIds(pageIds: string[]) {
  let todos = 0;
  let categories = 0;
  const errors: string[] = [];
  const gone: string[] = [];

  for (const pageId of pageIds) {
    try {
      const readAt = new Date();
      const page = await client().pages.retrieve({ page_id: pageId });
      if (!isFullPage(page)) continue;
      const database = await storePage(page, readAt);
      if (database === "todos") todos++;
      if (database === "categories") categories++;
    } catch (e) {
      // Archive the row, so that the cache stops treating it as live. Webhook callers
      // then close the Todoist mirror, as for any removed page.
      if (await isPageGone(e)) gone.push(pageId);
      errors.push(`${pageId}: ${(e as Error).message}`);
    }
  }
  await markNotionPagesGone(gone);

  const now = new Date();
  await db
    .insert(schema.syncState)
    .values({ source: "notion", lastIncrementalAt: now })
    .onConflictDoUpdate({
      target: schema.syncState.source,
      set: { lastIncrementalAt: now },
    });

  return { todos, categories, errors };
}

export async function updateNotionTodoStatus(
  pageId: string,
  status: "Not started" | "In progress" | "Done",
) {
  await client().pages.update({
    page_id: pageId,
    properties: {
      Status: { status: { name: status } },
    },
  });
}

export async function updateNotionFocus(pageId: string, focus: "Yes" | "No") {
  await client().pages.update({
    page_id: pageId,
    properties: {
      Focus: { select: { name: focus } },
    },
  });
}

/**
 * Writing `Date` replaces the whole property, so a page that holds a range loses
 * its end unless `dateEnd` says where that goes (see `rangeEndAfterMove`).
 */
export async function updateNotionTaskDate(
  pageId: string,
  date: { dueDate: string; dueTime?: string | null; dateEnd?: Date | null } | null,
) {
  let dateProp: { start: string; end?: string } | null = null;
  if (date) {
    const parsed = parseDueInput(date.dueDate, date.dueTime);
    dateProp = formatNotionDateProp(parsed, Boolean(date.dueTime), date.dateEnd);
  }

  await client().pages.update({
    page_id: pageId,
    properties: {
      Date: { date: dateProp },
    },
  });
}

/** Date-only project/trip `Date` property (not task due date/datetime). */
export async function updateNotionTripDates(
  pageId: string,
  args: { dateStart: string | null; dateEnd: string | null },
) {
  const startRaw = args.dateStart?.trim() ?? "";
  const endRaw = args.dateEnd?.trim() ?? "";
  if (endRaw && !startRaw) throw new Error("End date requires a start date");

  let dateProp: { start: string; end?: string } | null = null;
  if (startRaw) {
    const start = parseDateOnlyInput(startRaw);
    const end = endRaw ? parseDateOnlyInput(endRaw) : null;
    dateProp = formatNotionDateProp(start, false, end);
  }

  await client().pages.update({
    page_id: pageId,
    properties: {
      Date: { date: dateProp },
    },
  });
}

/**
 * Move a page to Notion's trash. Notion's "delete" is always this: the page
 * stays restorable from the trash for 30 days, so nothing is lost for good.
 */
export async function trashNotionPage(pageId: string) {
  await client().pages.update({ page_id: pageId, in_trash: true });
}

export type NotionTodoFieldUpdate = {
  title?: string;
  status?: NotionPage["status"];
  /** Pass `null` to clear the date. Leaving `end` out ends a range, like in `updateNotionTaskDate`. */
  date?: { value: Date; isDatetime: boolean; end?: Date | null } | null;
  /** Pass `null` to clear the priority select. */
  priority?: NotionPage["priority"] | null;
  /** The description. Pass "" to clear it. */
  notes?: string;
  /** The project's one-line status / next action. Pass `null` or "" to clear. */
  keyNextStep?: string | null;
};

/**
 * Update a To-Dos page with any subset of the synced fields in a single Notion API call.
 * Used by the orchestrator's Todoist→Notion mirror so all drifted fields land in one request.
 */
export async function updateNotionTodoFields(
  pageId: string,
  fields: NotionTodoFieldUpdate,
): Promise<void> {
  const properties: Record<string, unknown> = {};

  if (fields.title !== undefined) {
    const titleKey = await getTodosTitlePropertyName();
    properties[titleKey] = {
      title: [{ type: "text" as const, text: { content: fields.title } }],
    };
  }
  if (fields.status !== undefined && fields.status !== null) {
    properties.Status = { status: { name: fields.status } };
  }
  if (fields.date !== undefined) {
    properties.Date = {
      date: fields.date
        ? formatNotionDateProp(fields.date.value, fields.date.isDatetime, fields.date.end)
        : null,
    };
  }
  if (fields.priority !== undefined) {
    properties.Priority = fields.priority ? { select: { name: fields.priority } } : { select: null };
  }
  if (fields.notes !== undefined) properties.Notes = formatRichTextProp(fields.notes);
  if (fields.keyNextStep !== undefined) {
    properties["Key Next Step"] = formatRichTextProp(fields.keyNextStep);
  }

  if (Object.keys(properties).length === 0) return;

  await client().pages.update({
    page_id: pageId,
    properties: properties as never,
  });
}

export async function createNotionProject(input: {
  title: string;
  categoryId: string | null;
  focus: "Yes" | "No";
  /** `yyyy-mm-dd`; ignored unless set. */
  dateStart?: string | null;
  dateEnd?: string | null;
}): Promise<{ pageId: string }> {
  if (!process.env.NOTION_TOKEN) throw new Error("NOTION_TOKEN missing");
  if (!TODOS_DS) throw new Error("NOTION_TODOS_DATA_SOURCE_ID missing");
  const title = input.title.trim();
  if (!title) throw new Error("Project title is required");

  const dateStartRaw = input.dateStart?.trim() ?? "";
  const dateEndRaw = input.dateEnd?.trim() ?? "";
  if (dateEndRaw && !dateStartRaw) throw new Error("End date requires a start date");

  const titleKey = await getTodosTitlePropertyName();
  const properties: Record<string, unknown> = {
    [titleKey]: {
      title: [{ type: "text" as const, text: { content: title } }],
    },
    Status: { status: { name: "Not started" } },
    Focus: { select: { name: input.focus } },
  };

  if (input.categoryId) {
    properties.Category = { relation: [{ id: input.categoryId }] };
  }

  if (dateStartRaw) {
    const start = parseDateOnlyInput(dateStartRaw);
    const end = dateEndRaw ? parseDateOnlyInput(dateEndRaw) : null;
    properties.Date = { date: formatNotionDateProp(start, false, end) };
  }

  const pageId = await createTodosPage(properties);
  await syncNotionEntitiesByIds([pageId]);
  return { pageId };
}

/**
 * One `pages.create` against the To-Dos data source, shared by every creator in
 * this file.
 *
 * The catch is the point: `properties` is keyed by the memoized title property
 * name, so a database whose title column was renamed since the last cold start
 * would fail here and go on failing for the life of the warm instance. Dropping
 * the memo costs one extra read on the next attempt and nothing else.
 */
async function createTodosPage(properties: Record<string, unknown>): Promise<string> {
  if (!TODOS_DS) throw new Error("NOTION_TODOS_DATA_SOURCE_ID missing");
  try {
    const created = await client().pages.create({
      parent: { type: "data_source_id", data_source_id: TODOS_DS },
      properties: properties as never,
    });
    return created.id;
  } catch (e) {
    _todosTitleKey = null;
    throw e;
  }
}

function parseDateOnlyInput(input: string): Date {
  return parseDateOnlyLocalStrict(input);
}

function parseDueInput(dueDate: string, dueTime?: string | null): Date {
  const parsed = dueTime ? parseDateTimeLocal(dueDate, dueTime) : parseDateOnlyInput(dueDate);
  if (!parsed || Number.isNaN(parsed.getTime())) throw new Error("Invalid date");
  return parsed;
}

type DataSourceObjectResponse = {
  properties: Record<string, { type?: string; [k: string]: unknown }>;
};

async function retrieveTodosDataSource(): Promise<DataSourceObjectResponse> {
  if (!TODOS_DS) throw new Error("NOTION_TODOS_DATA_SOURCE_ID missing");
  const c = client() as unknown as {
    dataSources: { retrieve: (args: { data_source_id: string }) => Promise<DataSourceObjectResponse> };
  };
  return c.dataSources.retrieve({ data_source_id: TODOS_DS });
}

function formatNotionDateProp(
  d: Date,
  isDatetime: boolean,
  end?: Date | null,
): { start: string; end?: string } {
  // Notion wants both ends of a range in the same shape: two days or two times.
  const format = (value: Date) => (isDatetime ? value.toISOString() : formatDateOnlyLocal(value));
  return end ? { start: format(d), end: format(end) } : { start: format(d) };
}

/**
 * Notion takes at most 2,000 characters per piece of text and refuses the whole page
 * otherwise. A Todoist description can be eight times that, so cut long ones up.
 * Notion shows the pieces as one text.
 */
function formatRichTextProp(text: string | null) {
  // By whole characters (`u`), since half an emoji is not text. One can count as two.
  const pieces = (text?.trim() ?? "").match(/[\s\S]{1,1000}/gu) ?? [];
  return { rich_text: pieces.map((content) => ({ type: "text" as const, text: { content } })) };
}

/**
 * Memoized because it is a schema fact, not a row: a data source's title
 * property is renamed about as often as the database is rebuilt, and the
 * backfill would otherwise spend one `dataSources.retrieve` per page it
 * creates — a third of a small Notion rate budget on a constant.
 */
let _todosTitleKey: string | null = null;

/**
 * Resolves the To-Dos data source title property key (e.g. "Task name") for pages.create.
 */
export async function getTodosTitlePropertyName(): Promise<string> {
  if (_todosTitleKey) return _todosTitleKey;
  const ds = await retrieveTodosDataSource();
  for (const [key, cfg] of Object.entries(ds.properties ?? {})) {
    if (cfg && typeof cfg === "object" && "type" in cfg && cfg.type === "title") {
      _todosTitleKey = key;
      return key;
    }
  }
  throw new Error("To-Dos data source has no title property");
}

export type CreateTodoFromTodoistMirrorInput = {
  title: string;
  notionParentPageId: string;
  /**
   * Todoist-side task (DB row) used for Status / priority / dates on the new
   * Notion page. `raw` is in the pick because it is the only place the due's
   * time of day survives — see `todoistDueHasTime`.
   */
  task: Pick<
    TodoistTask,
    "checked" | "labels" | "priority" | "dueDate" | "description" | "raw"
  >;
};

export async function updateNotionTaskParent(
  notionPageId: string,
  parentPageId: string,
): Promise<void> {
  if (!process.env.NOTION_TOKEN) throw new Error("NOTION_TOKEN missing");
  if (!notionPageId) throw new Error("Missing task page");
  if (!parentPageId) throw new Error("Missing parent page");

  const [parentPage] = await db
    .select(notionPageColumns)
    .from(schema.notionPages)
    .where(eq(schema.notionPages.id, parentPageId));
  if (!parentPage) throw new Error("Parent Notion page not found");
  if (parentPage.archived || parentPage.ignore) {
    throw new Error("Parent task cannot be archived or ignored");
  }
  if (parentPage.parentId) {
    throw new Error("Choose a top-level Notion project row as the parent");
  }

  await client().pages.update({
    page_id: notionPageId,
    properties: {
      "Parent task": { relation: [{ id: parentPageId }] },
    } as never,
  });
  await syncNotionEntitiesByIds([notionPageId]);
}

/**
 * Creates a top-level To-Dos row — a *project*, in dashboard terms, since it
 * has no "Parent task".
 *
 * Only the Todoist → Notion backfill uses this, and only to stand up the Inbox
 * project when the workspace has none. Every mirrored task needs a parent to
 * hang from, and failing the whole pass over a missing landing pad is worse
 * than creating one row named exactly what the user would have named it.
 */
export async function createNotionTopLevelTodo(title: string): Promise<{ pageId: string }> {
  if (!process.env.NOTION_TOKEN) throw new Error("NOTION_TOKEN missing");
  if (!TODOS_DS) throw new Error("NOTION_TODOS_DATA_SOURCE_ID missing");
  const name = title.trim();
  if (!name) throw new Error("Project title is required");

  const titleKey = await getTodosTitlePropertyName();
  const pageId = await createTodosPage({
    [titleKey]: { title: [{ type: "text" as const, text: { content: name } }] },
    Status: { status: { name: "Not started" } },
  });
  await syncNotionEntitiesByIds([pageId]);
  return { pageId };
}

/**
 * Creates a sub-task page under the To-Dos data source with "Parent task" set.
 * Caller must validate the parent is a top-level project row; syncs the new page into `notion_pages`.
 */
export async function createTodoPageFromTodoistMirror(
  input: CreateTodoFromTodoistMirrorInput,
): Promise<{ pageId: string }> {
  if (!process.env.NOTION_TOKEN) throw new Error("NOTION_TOKEN missing");
  if (!TODOS_DS) throw new Error("NOTION_TODOS_DATA_SOURCE_ID missing");

  const titleKey = await getTodosTitlePropertyName();
  const t = {
    id: "temp",
    projectId: null,
    parentId: null,
    content: input.title,
    dueDate: input.task.dueDate,
    dueString: null,
    dueIsRecurring: false,
    priority: input.task.priority,
    checked: input.task.checked,
    labels: input.task.labels ?? [],
    description: input.task.description ?? null,
    raw: {},
    updatedAt: new Date(),
  } as unknown as TodoistTask;

  const status = notionStatusFromTodoist(t);
  const priorityName = PRIORITY_TODOIST_TO_NOTION[input.task.priority] ?? null;

  const properties: Record<string, unknown> = {
    [titleKey]: {
      title: [{ type: "text" as const, text: { content: input.title } }],
    },
    Status: { status: { name: status } },
    "Parent task": { relation: [{ id: input.notionParentPageId }] },
  };

  if (priorityName) {
    properties.Priority = { select: { name: priorityName } };
  }
  if (input.task.description?.trim()) {
    properties.Notes = formatRichTextProp(input.task.description);
  }

  const due = input.task.dueDate;
  if (due) {
    // A timed Todoist due has to reach Notion as a datetime. Writing it
    // date-only used to bake the disagreement in permanently: the link row
    // records whatever the two sides look like the moment it is created, so
    // "7pm here, midnight there" became the in-sync hash and the drift scan
    // never had a reason to look again.
    const raw = input.task.raw as { due?: TodoistDueLike } | null;
    properties.Date = {
      date: formatNotionDateProp(due, todoistDueHasTime(raw?.due)),
    };
  }

  const pageId = await createTodosPage(properties);
  await syncNotionEntitiesByIds([pageId]);
  return { pageId };
}
