import * as chrono from "chrono-node";

/**
 * Takes the first date out of quick-add text: "Reply to Sam tomorrow 9am" is
 * "Reply to Sam", due tomorrow at nine.
 *
 * "3/10" is the third of October here, as everywhere else on the dashboard. A
 * day without its year is the next one that comes.
 *
 * Apart from `quick-add.ts`, which the browser loads too: chrono is large.
 */
export function extractDue(
  s: string,
  now: Date,
): { text: string; due: Date | null; hasTime: boolean } {
  const [found] = chrono.en.GB.parse(s, now, { forwardDate: true });
  if (!found) return { text: s, due: null, hasTime: false };

  const due = found.start.date();
  // "In 2 hours" comes back to the millisecond. Whole minutes are all the two apps show.
  due.setSeconds(0, 0);
  const text = (s.slice(0, found.index) + s.slice(found.index + found.text.length))
    .replace(/\s+/g, " ")
    .trim();
  return { text, due, hasTime: found.start.isCertain("hour") };
}
