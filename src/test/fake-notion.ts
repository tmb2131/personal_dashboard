/**
 * An in-memory Notion, answering the page and data source endpoints this app
 * calls.
 *
 * Two behaviours matter to these tests:
 *
 * - Writing a Date property replaces it. A write that gives only `start` ends a
 *   date range, because the missing `end` is stored as "no end".
 * - `last_edited_time` only has minute precision.
 * - One piece of text holds at most 2,000 characters. Longer ones are refused.
 */
import type { ApiRequest } from "./fake-todoist";

export const TODOS_DATA_SOURCE = "ds-todos";
export const CATEGORIES_DATA_SOURCE = "ds-categories";

type RichText = { type: string; text: { content: string }; plain_text: string };
type DateValue = { start: string; end: string | null; time_zone: string | null };
type Property = Record<string, unknown> & { type: string };

export type FakePage = {
  object: "page";
  id: string;
  created_time: string;
  last_edited_time: string;
  archived: boolean;
  in_trash: boolean;
  parent: { type: "data_source_id"; data_source_id: string };
  properties: Record<string, Property>;
  url: string;
};

export type PageSeed = {
  id?: string;
  title: string;
  status?: "Not started" | "In progress" | "Done" | null;
  date?: { start: string; end?: string | null } | null;
  priority?: "Low" | "Medium" | "High" | null;
  /** The project page this task sits under. */
  parent?: string;
  category?: string;
  notes?: string;
};

const nowToTheMinute = () => `${new Date().toISOString().slice(0, 16)}:00.000Z`;

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const failure = (status: number, code: string, message: string) =>
  reply(status, { object: "error", status, code, message });

const text = (content: string | undefined): RichText[] =>
  content ? [{ type: "text", text: { content }, plain_text: content }] : [];

const select = (name: string | null | undefined) => (name ? { name } : null);

/** What there is to choose from, before anybody changes it. */
const defaultOptions = (): Record<string, { type: "status" | "select"; names: string[] }> => ({
  Status: { type: "status", names: ["Not started", "In progress", "Done"] },
  Priority: { type: "select", names: ["Low", "Medium", "High"] },
});

function dateValue(value: { start: string; end?: string | null } | null | undefined): DateValue | null {
  if (!value) return null;
  // Notion hands times back with an offset, never with a trailing Z.
  const offset = (s: string) => s.replace(/Z$/, "+00:00");
  return { start: offset(value.start), end: value.end ? offset(value.end) : null, time_zone: null };
}

const tooLong = (properties: Record<string, unknown>) =>
  Object.values(properties).some((property) => {
    const { title, rich_text } = property as { title?: RichText[]; rich_text?: RichText[] };
    return (title ?? rich_text)?.some((piece) => piece.text.content.length > 2_000);
  });

/** Turn the property shapes a write sends into the ones a read returns. */
function stored(properties: Record<string, unknown>): Record<string, Property> {
  const out: Record<string, Property> = {};
  for (const [name, raw] of Object.entries(properties)) {
    const value = raw as Record<string, unknown>;
    const type = ["title", "rich_text", "select", "status", "date", "relation", "checkbox"].find(
      (candidate) => candidate in value,
    );
    if (!type) throw new Error(`Fake Notion cannot store ${name}: ${JSON.stringify(raw)}`);
    if (type === "title" || type === "rich_text") {
      const parts = value[type] as { text?: { content: string }; plain_text?: string }[];
      out[name] = {
        type,
        [type]: parts.flatMap((part) => text(part.text?.content ?? part.plain_text)),
      };
    } else if (type === "date") {
      out[name] = { type, date: dateValue(value.date as { start: string } | null) };
    } else {
      out[name] = { type, [type]: value[type] };
    }
  }
  return out;
}

export class FakeNotion {
  pages = new Map<string, FakePage>();
  /**
   * Whether the integration may see the databases. Moving one elsewhere in Notion can
   * end that. Notion then says "not found" about all of it, as if it had been deleted.
   */
  connected = true;
  private options = defaultOptions();
  private sequence = 0;

  reset() {
    this.pages.clear();
    this.connected = true;
    this.options = defaultOptions();
    this.sequence = 0;
  }

  addPage(seed: PageSeed): FakePage {
    return this.add(seed.id, TODOS_DATA_SOURCE, {
      "Task name": { type: "title", title: text(seed.title) },
      Status: {
        type: "status",
        status: select(seed.status === undefined ? "Not started" : seed.status),
      },
      Date: { type: "date", date: dateValue(seed.date) },
      Priority: { type: "select", select: select(seed.priority) },
      Focus: { type: "select", select: null },
      "Trip Status": { type: "status", status: null },
      Category: { type: "relation", relation: seed.category ? [{ id: seed.category }] : [] },
      "Parent task": { type: "relation", relation: seed.parent ? [{ id: seed.parent }] : [] },
      "Key Next Step": { type: "rich_text", rich_text: [] },
      "Next Steps": { type: "rich_text", rich_text: [] },
      Notes: { type: "rich_text", rich_text: text(seed.notes) },
      Archived: { type: "checkbox", checkbox: false },
      Ignore: { type: "checkbox", checkbox: false },
    });
  }

  addCategory(id: string, title: string) {
    this.add(id, CATEGORIES_DATA_SOURCE, { Name: { type: "title", title: text(title) } });
  }

  private add(id: string | undefined, dataSource: string, properties: Record<string, Property>) {
    const page: FakePage = {
      object: "page",
      id: id ?? `notion-page-${++this.sequence}`,
      created_time: nowToTheMinute(),
      last_edited_time: nowToTheMinute(),
      archived: false,
      in_trash: false,
      parent: { type: "data_source_id", data_source_id: dataSource },
      properties,
      url: "https://www.notion.so/page",
    };
    this.pages.set(page.id, page);
    return page;
  }

  /** The fields these tests care about, read back the way a person would see them. */
  page(id: string) {
    const page = this.pages.get(id);
    if (!page) throw new Error(`No fake Notion page ${id}`);
    const read = <T>(name: string) =>
      page.properties[name][page.properties[name].type] as T;
    const date = read<DateValue | null>("Date");
    return {
      title: read<RichText[]>("Task name").map((part) => part.plain_text).join(""),
      status: read<{ name: string } | null>("Status")?.name ?? null,
      date: date && { start: date.start, end: date.end },
      priority: read<{ name: string } | null>("Priority")?.name ?? null,
      notes: read<RichText[]>("Notes").map((part) => part.plain_text).join(""),
    };
  }

  pageTitled(title: string) {
    const matches = [...this.pages.keys()].filter(
      (id) => this.pages.get(id)!.properties["Task name"] && this.page(id).title === title,
    );
    if (matches.length !== 1) {
      throw new Error(`Expected one fake Notion page "${title}", found ${matches.length}`);
    }
    return { id: matches[0], ...this.page(matches[0]) };
  }

  /** An edit the user makes in Notion, in the same shape the API writes. */
  edit(id: string, properties: Record<string, unknown>) {
    const page = this.pages.get(id);
    if (!page) throw new Error(`No fake Notion page ${id}`);
    Object.assign(page.properties, stored(properties));
    page.last_edited_time = nowToTheMinute();
  }

  /** Give an option another name. Every page that has it shows the new one. */
  renameOption(property: string, from: string, to: string) {
    const { type, names } = this.options[property];
    names.splice(names.indexOf(from), 1, to);
    for (const { properties } of this.pages.values()) {
      const chosen = properties[property]?.[type] as { name: string } | null | undefined;
      if (chosen?.name === from) chosen.name = to;
    }
  }

  /** Give a column another name. The pages have their values under that one then. */
  renameColumn(from: string, to: string) {
    for (const page of this.pages.values()) {
      const { [from]: column, ...others } = page.properties;
      page.properties = column ? { ...others, [to]: column } : others;
    }
  }

  handle({ method, path, body }: ApiRequest): Response {
    if (!this.connected) return failure(404, "object_not_found", `Could not find ${path}.`);
    const [resource, id, action] = path.replace(/^\/v1\//, "").split("/");
    if (resource === "data_sources" && action === "query") return this.query(id, body);
    if (resource === "data_sources") {
      return reply(200, {
        object: "data_source",
        id,
        properties: {
          "Task name": { id: "title", type: "title", title: {} },
          ...Object.fromEntries(
            Object.entries(this.options).map(([property, { type, names }]) => [
              property,
              { type, [type]: { options: names.map((name) => ({ name })) } },
            ]),
          ),
        },
      });
    }
    if (resource !== "pages") {
      return failure(404, "object_not_found", `Fake Notion has no ${method} ${path}`);
    }

    if (body.properties && tooLong(body.properties as Record<string, unknown>)) {
      return failure(400, "validation_error", "text.content.length should be ≤ `2000`");
    }

    if (!id) {
      const created = this.addPage({ title: "" });
      const parent = body.parent as { data_source_id: string };
      created.parent.data_source_id = parent.data_source_id;
      Object.assign(created.properties, stored(body.properties as Record<string, unknown>));
      return reply(200, created);
    }

    const page = this.pages.get(id);
    if (!page) return failure(404, "object_not_found", `Could not find page with ID: ${id}.`);
    if (method === "PATCH") {
      if (page.in_trash && body.in_trash !== false) {
        return failure(400, "validation_error", "Can't edit block that is archived.");
      }
      if (body.properties) {
        Object.assign(page.properties, stored(body.properties as Record<string, unknown>));
      }
      if (typeof body.in_trash === "boolean") {
        page.in_trash = body.in_trash;
        page.archived = body.in_trash;
      }
      page.last_edited_time = nowToTheMinute();
    }
    return reply(200, page);
  }

  private query(dataSource: string, body: Record<string, unknown>): Response {
    const all = [...this.pages.values()].filter(
      (page) => page.parent.data_source_id === dataSource && !page.in_trash,
    );
    const from = Number(body.start_cursor ?? 0);
    const size = Number(body.page_size ?? 100);
    const more = from + size < all.length;
    return reply(200, {
      object: "list",
      results: all.slice(from, from + size),
      has_more: more,
      next_cursor: more ? String(from + size) : null,
    });
  }
}
