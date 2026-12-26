/** The looks that the small forms of the dashboard share. */

// On layer 2 for a finger, because the buttons around it reach further than they look:
// see `tap-area` in globals.css.
export const FIELD =
  "rounded border border-border bg-bg text-fg placeholder:text-fg-subtle disabled:opacity-50 pointer-coarse:relative pointer-coarse:z-2";

export const BUTTON =
  "tap-area rounded border border-border bg-bg px-2 py-1 text-[11px] text-fg-muted transition-colors hover:text-fg disabled:opacity-50";

/** The one that saves. */
export const MAIN_BUTTON =
  "tap-area rounded border border-fg-subtle bg-bg px-2 py-1 text-[11px] font-medium text-fg transition-colors hover:border-fg disabled:border-border disabled:opacity-50";

/** Below a list: adds something to it, or shows the rest of it. */
export const LIST_BUTTON =
  "flex w-full items-center gap-2 rounded-lg px-5 py-2.5 text-left text-[12px] text-fg-subtle transition-colors duration-200 ease-out hover:bg-bg-elevated/50 hover:text-fg motion-reduce:duration-0";

export const LINK =
  "tap-area underline decoration-dotted underline-offset-2 transition-colors hover:text-fg";

/**
 * For what a row shows only while the mouse is on it or the focus is in it. The row
 * is its `group`. Faded out, not hidden: the Tab key passes over what is hidden,
 * even where it would show as soon as the focus gets there.
 */
export const ON_DEMAND =
  "pointer-fine:pointer-events-none pointer-fine:opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-has-focus-visible:pointer-events-auto group-has-focus-visible:opacity-100";
