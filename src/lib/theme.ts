export type Theme = "dark" | "light";

const STORAGE_KEY = "dashboard-theme";
export const THEME_CHANGE_EVENT = "dashboard-theme-changed";

/** `--bg` of each theme, for the browser's own bars around the page. */
export const THEME_BACKGROUND: Record<Theme, string> = { light: "#f5f1e8", dark: "#1a1814" };

/**
 * Goes into <head> and runs before anything is drawn. Applying the chosen theme
 * from an effect showed the system's one first, on every load.
 */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("${STORAGE_KEY}");if(t==="dark"||t==="light")document.documentElement.classList.add("theme-"+t)}catch(e){}})()`;

function applyTheme(theme: Theme): void {
  const html = document.documentElement;
  html.classList.toggle("theme-dark", theme === "dark");
  html.classList.toggle("theme-light", theme === "light");
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.setAttribute("content", THEME_BACKGROUND[theme]);
  }
}

export function currentTheme(): Theme {
  if (typeof document === "undefined") return "dark";
  const html = document.documentElement;
  if (html.classList.contains("theme-dark")) return "dark";
  if (html.classList.contains("theme-light")) return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function toggleTheme(): Theme {
  const next: Theme = currentTheme() === "dark" ? "light" : "dark";
  applyTheme(next);
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Storage unavailable (private mode, full disk): the choice lasts until reload.
  }
  window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { theme: next } }));
  return next;
}

/** Finishes what `THEME_SCRIPT` began: the rest of the head isn't there yet when it runs. */
export function loadStoredTheme(): void {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "dark" || stored === "light") applyTheme(stored);
  } catch {
    // Storage unavailable: the system's theme it is.
  }
}
