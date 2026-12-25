import { Client } from "@notionhq/client";
import { db, schema } from "@/lib/db";
import { eq, inArray, sql } from "drizzle-orm";
import {
  formatDateOnlyLocal,
  parseDateOnlyLocalStrict,
  parseDateTimeLocal,
} from "@/lib/date-utils";
import { todoistDueHasTime, type TodoistDueLike } from "@/lib/todoist-due";
import { logAudit } from "@/lib/sync/audit";
import { isNotionObjectNotFound, selectVanishedTodoPageIds } from "@/lib/sync/link-sync-rules";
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

export type NotionTodoRowInput = {
  id: string;
  archived: boolean;
  properties: AnyProp;
  raw: unknown;
} & { syncedAt?: Date };

/** Map a To-Dos data-source row or retrieved page into a DB insert shape. */
export function mapTodoPageRow(p: NotionTodoRowInput, syncedAt: Date) {
  const props = p.properties;
  const date = readDate(props, "Date");
  return {
    id: p.id,
    categoryId: readRelationFirst(props, "Category"),
    title: readTitle(props) || "(untitled)",
    status: (readStatus(props, "Status") ?? null) as never,
    dateStart: date.start,
    dateEnd: date.end,
    dateIsDatetime: date.isDatetime,
    priority: (readSelect(props, "Priority") ?? null) as never,
    focus: (readSelect(props, "Focus") ?? null) as never,
    tripStatus: (readStatus(props, "Trip Status") ?? null) as never,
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

function sameTime(a: Date | null, b: Date | null) {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

function notionTodoRowsMatch(existing: NotionPage, next: ReturnType<typeof mapTodoPageRow>) {
  return (
    existing.categoryId === next.categoryId &&
    existing.title === next.title &&
    existing.status === next.status &&
    sameTime(existing.dateStart, next.dateStart) &&
    sameTime(existing.dateEnd, next.dateEnd) &&
    existing.dateIsDatetime === next.dateIsDatetime &&
    existing.priority === next.priority &&
    existing.focus === next.focus &&
    existing.tripStatus === next.tripStatus &&
    existing.parentId === next.parentId &&
    existing.keyNextStep === next.keyNextStep &&
    existing.nextSteps === next.nextSteps &&
    existing.notes === next.notes &&
    existing.archived === next.archived &&
    existing.ignore === next.ignore
  );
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

/**
 * Cached rows a full sync did not see are only checked once they have been
 * missing this long, so a page created moments ago and not yet in the query
 * results is left alone.
 */
const VANISHED_GRACE_MS = 5 * 60 * 1000;
/** One `pages.retrieve` each; the rest wait for the next full sync. */
const VANISHED_CHECKS_PER_SYNC = 10;

/**
 * Record that Notion no longer has these pages: deleted, or no longer shared
 * with the integration. They become archived rows, which is how the app
 * already reads "removed in Notion": hidden from the dashboard, and their
 * Todoist mirrors closed by the next mirror pass.
 */
export async function markNotionPagesGone(pageIds: string[]) {
  if (!pageIds.length) return;
  const now = new Date();
  await db
    .update(schema.notionPages)
    .set({ archived: true, updatedAt: now, lastSyncedAt: now })
    .where(inArray(schema.notionPages.id, pageIds));
}

/**
 * Confirm with Notion which unseen cached rows are really gone, and archive
 * those. See `selectVanishedTodoPageIds` for why absence alone is not enough.
 * A page that still exists outside the trash is left as it is; any error other
 * than "not found" proves nothing, so that row waits for the next sync.
 */
async function archiveVanishedTodoPages(
  cached: { id: string; archived: boolean; lastSyncedAt: Date }[],
  seenIds: Set<string>,
  syncStartedAt: Date,
): Promise<number> {
  const candidates = selectVanishedTodoPageIds({
    cached,
    seenIds,
    syncedBefore: new Date(syncStartedAt.getTime() - VANISHED_GRACE_MS),
    limit: VANISHED_CHECKS_PER_SYNC,
  });
  const gone: string[] = [];
  for (const pageId of candidates) {
    try {
      const page = await client().pages.retrieve({ page_id: pageId });
      const trashed = page as { in_trash?: boolean; archived?: boolean };
      if (trashed.in_trash || trashed.archived) gone.push(pageId);
    } catch (e) {
      if (isNotionObjectNotFound(e)) gone.push(pageId);
    }
  }
  if (gone.length) {
    await markNotionPagesGone(gone);
    await logAudit({ source: "notion-sync", op: "pages_gone", payload: { pageIds: gone } });
  }
  return gone.length;
}

export async function syncNotion() {
  const syncStartedAt = new Date();
  const [todos, categories] = await Promise.all([
    queryAll(TODOS_DS),
    queryAll(CATEGORIES_DS),
  ]);

  const now = new Date();
  let gone = 0;

  if (categories.length) {
    await db
      .insert(schema.notionCategories)
      .values(
        categories.map((c) =>
          mapCategoryRow(
            { id: c.id, archived: c.archived, properties: c.properties, raw: c },
            now,
          ),
        ),
      )
      .onConflictDoUpdate({
        target: schema.notionCategories.id,
        set: {
          title: sql`excluded.title`,
          archived: sql`excluded.archived`,
          raw: sql`excluded.raw`,
          updatedAt: sql`excluded.updated_at`,
          lastSyncedAt: sql`excluded.last_synced_at`,
        },
      });
  }

  if (todos.length) {
    const existingPages = await db.select().from(schema.notionPages);
    const existingPageById = new Map(existingPages.map((p) => [p.id, p]));
    const pageRows = todos.map((p) =>
      mapTodoPageRow({ id: p.id, archived: p.archived, properties: p.properties, raw: p }, now),
    );
    for (const row of pageRows) {
      const existing = existingPageById.get(row.id);
      // Unchanged row: keep its updatedAt (lastSyncedAt still advances). Reconcile
      // tie-breaks conflicts by the newer-side-wins rule, so updatedAt must
      // approximate when the page last changed, not when it was last polled.
      if (existing && notionTodoRowsMatch(existing, row)) {
        row.updatedAt = existing.updatedAt;
      }
    }
    await db
      .insert(schema.notionPages)
      .values(pageRows)
      .onConflictDoUpdate({
        target: schema.notionPages.id,
        set: {
          categoryId: sql`excluded.category_id`,
          title: sql`excluded.title`,
          status: sql`excluded.status`,
          dateStart: sql`excluded.date_start`,
          dateEnd: sql`excluded.date_end`,
          dateIsDatetime: sql`excluded.date_is_datetime`,
          priority: sql`excluded.priority`,
          focus: sql`excluded.focus`,
          tripStatus: sql`excluded.trip_status`,
          parentId: sql`excluded.parent_id`,
          keyNextStep: sql`excluded.key_next_step`,
          nextSteps: sql`excluded.next_steps`,
          notes: sql`excluded.notes`,
          archived: sql`excluded.archived`,
          ignore: sql`excluded.ignore`,
          raw: sql`excluded.raw`,
          updatedAt: sql`excluded.updated_at`,
          lastSyncedAt: sql`excluded.last_synced_at`,
        },
      });

    // Housekeeping on top of a sync that already succeeded, so a failure here
    // is logged rather than failing the sync.
    try {
      gone = await archiveVanishedTodoPages(
        existingPages,
        new Set(todos.map((p) => p.id)),
        syncStartedAt,
      );
    } catch (e) {
      await logAudit({ source: "notion-sync", op: "pages_gone_error", error: (e as Error).message });
    }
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

  return { categories: categories.length, todos: todos.length, gone };
}

/** Upsert a single page retrieved from the Notion API (todo vs category by presence of `Status`). */
export async function syncNotionEntitiesByIds(
  pageIds: string[],
  hintById?: Map<string, "todo" | "category">,
) {
  const now = new Date();
  let todos = 0;
  let categories = 0;
  const errors: string[] = [];
  const gone: string[] = [];
  const c = client();

  for (const pageId of pageIds) {
    try {
      const hint = hintById?.get(pageId);
      const page = await c.pages.retrieve({ page_id: pageId });
      if (!("properties" in page) || !page.properties) continue;
      const props = page.properties as AnyProp;

      const isTodo =
        hint === "todo" ||
        (hint !== "category" &&
          Object.prototype.hasOwnProperty.call(props, "Status"));

      if (isTodo) {
        const row = mapTodoPageRow(
          {
            id: page.id,
            archived: Boolean(page.in_trash || page.archived),
            properties: props,
            raw: page,
          },
          now,
        );
        await db
          .insert(schema.notionPages)
          .values(row)
          .onConflictDoUpdate({
            target: schema.notionPages.id,
            set: {
              categoryId: sql`excluded.category_id`,
              title: sql`excluded.title`,
              status: sql`excluded.status`,
              dateStart: sql`excluded.date_start`,
              dateEnd: sql`excluded.date_end`,
              dateIsDatetime: sql`excluded.date_is_datetime`,
              priority: sql`excluded.priority`,
              focus: sql`excluded.focus`,
              tripStatus: sql`excluded.trip_status`,
              parentId: sql`excluded.parent_id`,
              keyNextStep: sql`excluded.key_next_step`,
              nextSteps: sql`excluded.next_steps`,
              notes: sql`excluded.notes`,
              archived: sql`excluded.archived`,
              ignore: sql`excluded.ignore`,
              raw: sql`excluded.raw`,
              updatedAt: sql`excluded.updated_at`,
              lastSyncedAt: sql`excluded.last_synced_at`,
            },
          });
        todos++;
      } else {
        const row = mapCategoryRow(
          {
            id: page.id,
            archived: Boolean(page.in_trash || page.archived),
            properties: props,
            raw: page,
          },
          now,
        );
        await db
          .insert(schema.notionCategories)
          .values(row)
          .onConflictDoUpdate({
            target: schema.notionCategories.id,
            set: {
              title: sql`excluded.title`,
              archived: sql`excluded.archived`,
              raw: sql`excluded.raw`,
              updatedAt: sql`excluded.updated_at`,
              lastSyncedAt: sql`excluded.last_synced_at`,
            },
          });
        categories++;
      }
    } catch (e) {
      // Deleted (or unshared) pages answer "not found". Archive their rows so
      // the cache stops treating them as live; webhook callers then close the
      // Todoist mirror like for any removed page.
      if (isNotionObjectNotFound(e)) gone.push(pageId);
      errors.push(`${pageId}: ${(e as Error).message}`);
    }
  }
  await markNotionPagesGone(gone);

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
  if (fields.keyNextStep !== undefined) {
    const text = fields.keyNextStep?.trim() ?? "";
    properties["Key Next Step"] = {
      rich_text: text ? [{ type: "text" as const, text: { content: text } }] : [],
    };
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
  await syncNotionEntitiesByIds([pageId], new Map([[pageId, "todo"]]));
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

function formatNotionDateProp(
  d: Date,
  isDatetime: boolean,
  end?: Date | null,
): { start: string; end?: string } {
  // Notion wants both ends of a range in the same shape: two days or two times.
  const format = (value: Date) => (isDatetime ? value.toISOString() : formatDateOnlyLocal(value));
  return end ? { start: format(d), end: format(end) } : { start: format(d) };
}

function formatRichTextProp(text: string | null): { rich_text: { type: "text"; text: { content: string } }[] } {
  const content = text?.trim() ?? "";
  return {
    rich_text: content ? [{ type: "text", text: { content } }] : [],
  };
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
  if (!TODOS_DS) throw new Error("NOTION_TODOS_DATA_SOURCE_ID missing");
  const c = client() as unknown as {
    dataSources: { retrieve: (args: { data_source_id: string }) => Promise<DataSourceObjectResponse> };
  };
  const ds = await c.dataSources.retrieve({ data_source_id: TODOS_DS });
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

export async function createNotionProjectSubtask(input: {
  notionParentPageId: string;
  title: string;
  dueDate: string | null;
  /** Local `HH:mm`; a due date without one is a whole day. */
  dueTime?: string | null;
  description?: string | null;
  priority?: NotionPage["priority"] | null;
}): Promise<{ pageId: string }> {
  if (!process.env.NOTION_TOKEN) throw new Error("NOTION_TOKEN missing");
  if (!TODOS_DS) throw new Error("NOTION_TODOS_DATA_SOURCE_ID missing");
  const title = input.title.trim();
  if (!title) throw new Error("Task title is required");

  const titleKey = await getTodosTitlePropertyName();
  const properties: Record<string, unknown> = {
    [titleKey]: {
      title: [{ type: "text" as const, text: { content: title } }],
    },
    Status: { status: { name: "Not started" } },
    "Parent task": { relation: [{ id: input.notionParentPageId }] },
  };

  if (input.dueDate) {
    const due = parseDueInput(input.dueDate, input.dueTime);
    properties.Date = { date: formatNotionDateProp(due, Boolean(input.dueTime)) };
  }
  if (input.description?.trim()) {
    properties.Notes = formatRichTextProp(input.description);
  }
  if (input.priority) {
    properties.Priority = { select: { name: input.priority } };
  }

  const pageId = await createTodosPage(properties);
  await syncNotionEntitiesByIds([pageId], new Map([[pageId, "todo"]]));
  return { pageId };
}

/**
 * Rename a sub-task and, when `description` is given, rewrite its notes. The date
 * is not this function's business: `updateNotionTaskDate` writes that one, and
 * only when somebody actually changed it.
 */
export async function updateNotionProjectSubtask(input: {
  notionPageId: string;
  title: string;
  description?: string | null;
}) {
  if (!process.env.NOTION_TOKEN) throw new Error("NOTION_TOKEN missing");
  const title = input.title.trim();
  if (!title) throw new Error("Task title is required");

  const titleKey = await getTodosTitlePropertyName();
  const properties: Record<string, unknown> = {
    [titleKey]: {
      title: [{ type: "text" as const, text: { content: title } }],
    },
  };
  if (input.description !== undefined) {
    properties.Notes = formatRichTextProp(input.description);
  }

  await client().pages.update({
    page_id: input.notionPageId,
    properties: properties as never,
  });
  await syncNotionEntitiesByIds([input.notionPageId], new Map([[input.notionPageId, "todo"]]));
}

export async function updateNotionTaskParent(
  notionPageId: string,
  parentPageId: string,
): Promise<void> {
  if (!process.env.NOTION_TOKEN) throw new Error("NOTION_TOKEN missing");
  if (!notionPageId) throw new Error("Missing task page");
  if (!parentPageId) throw new Error("Missing parent page");

  const [parentPage] = await db
    .select()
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
  await syncNotionEntitiesByIds([notionPageId], new Map([[notionPageId, "todo"]]));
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
  await syncNotionEntitiesByIds([pageId], new Map([[pageId, "todo"]]));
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
  await syncNotionEntitiesByIds([pageId], new Map([[pageId, "todo"]]));
  return { pageId };
}
