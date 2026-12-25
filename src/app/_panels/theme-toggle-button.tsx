"use client";

import { useSyncExternalStore } from "react";
import { currentTheme, THEME_CHANGE_EVENT, toggleTheme, type Theme } from "@/lib/theme";

function subscribeToTheme(onChange: () => void) {
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  return () => window.removeEventListener(THEME_CHANGE_EVENT, onChange);
}

export function ThemeToggleButton() {
  const theme = useSyncExternalStore<Theme | null>(subscribeToTheme, currentTheme, () => null);
  const isDark = theme === "dark";
  const label = `Switch to ${isDark ? "light" : "dark"} theme`;

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={label}
      title={`${label} (⇧D)`}
      className="tap-area inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-bg transition-colors duration-200 ease-out hover:bg-bg-elevated motion-safe:active:scale-[0.98] motion-reduce:duration-0"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-3.5 w-3.5"
        aria-hidden="true"
      >
        {isDark ? (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
          </>
        ) : (
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        )}
      </svg>
    </button>
  );
}
