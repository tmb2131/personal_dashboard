"use client";

import { cn } from "@/lib/utils";

/**
 * A pill that says what is chosen and opens the system's own menu to change it.
 * The real select lies over the pill, unseen.
 */
export function PillSelect<T extends string>({
  value,
  options,
  label,
  disabled,
  onChange,
  className,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  /** What is being chosen, for screen readers. */
  label: string;
  disabled: boolean;
  onChange: (next: T) => void;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "relative inline-flex h-5 shrink-0 items-center rounded-full bg-pill-bg px-2 text-[10px] tracking-[0.08em] text-pill-fg uppercase outline-offset-2 outline-accent has-focus-visible:outline-2",
        className,
        disabled && "opacity-60",
      )}
    >
      <span aria-hidden>{options.find((option) => option.value === value)?.label}</span>
      <select
        value={value}
        onChange={(e) => {
          const next = options.find((option) => option.value === e.target.value);
          if (next) onChange(next.value);
        }}
        disabled={disabled}
        aria-label={label}
        // Larger for a finger, but below the names and dates around it: see `tap-area`.
        className="absolute inset-0 z-1 cursor-pointer opacity-0 pointer-coarse:-inset-y-2.5"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </span>
  );
}
