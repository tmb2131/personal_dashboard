/** Todoist's own scale: p1 is the most urgent, p4 the least. */
export type QuickAddPriority = 1 | 2 | 3 | 4;

/**
 * Pulls a standalone `p1`-`p4` (or `!1`-`!4`) token out of quick-add text.
 *
 * The token has to stand alone so ordinary words survive: "stop 15 min" and
 * "op1 review" keep their text and report no priority.
 */
export function extractPriority(s: string): {
  text: string;
  priority: QuickAddPriority | null;
} {
  const m = s.match(/(^|\s)(?:p|!)([1-4])(?=\s|$)/i);
  if (!m) return { text: s.trim(), priority: null };

  const text = s.replace(m[0], " ").replace(/\s+/g, " ").trim();
  return { text, priority: Number(m[2]) as QuickAddPriority };
}

/** Quick-add's p1-p4 to the Todoist API's inverted 1-4 scale. */
export function toTodoistApiPriority(priority: QuickAddPriority): number {
  return 5 - priority;
}

export function extractProject(s: string): { text: string; projectName: string | null } {
  const bracket = s.match(/(^|\s)@\{([^}]+)\}/);
  if (bracket) {
    const projectName = bracket[2].trim();
    const text = s.replace(bracket[0], "").trim();
    return { text, projectName: projectName || null };
  }
  // One word, in any alphabet. A hyphen stands for a space.
  const m = s.match(/(^|\s)@([\p{L}\p{M}\p{N}_/-]+)/u);
  if (!m) return { text: s.trim(), projectName: null };
  const projectName = m[2].replace(/-/g, " ").trim();
  const text = s.replace(m[0], "").trim();
  return { text, projectName };
}

const MAX_SUGGESTIONS = 7;

/**
 * The projects that an `@mention` being typed could still become, best guess
 * first: titles that start with it, then those where a later word does, then
 * those that have it anywhere. Empty when nothing is being mentioned.
 */
export function suggestProjects<P extends { title: string }>(value: string, projects: P[]): P[] {
  // Up to the end of the text, so a mention that has been finished is left alone.
  const query = /(?:^|\s)@([^\s@]*)$/.exec(value)?.[1].toLowerCase();
  if (query === undefined) return [];

  const rank = (title: string) => {
    const at = title.toLowerCase().indexOf(query);
    if (at <= 0) return at === 0 ? 0 : Infinity;
    return title.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(query)) ? 1 : 2;
  };
  return projects
    .map((project) => ({ project, rank: rank(project.title) }))
    .filter((p) => p.rank !== Infinity)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MAX_SUGGESTIONS)
    .map((p) => p.project);
}

/** The text with the mention at its end turned into the chosen project. */
export function completeMention(value: string, title: string): string {
  return `${value.slice(0, value.lastIndexOf("@"))}${mentionOf(title)} `;
}

export function mentionOf(title: string): string {
  return `@{${title}}`;
}
