"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { useRouter } from "next/navigation";
import { completeMention, mentionOf, suggestProjects } from "@/lib/quick-add";
import { cn, quote } from "@/lib/utils";
import { LIST_BUTTON } from "./controls";
import { useProjectPicklist, type NotionProjectOption } from "./project-picklist-context";
import { quickAddAction } from "./server-actions";
import { isForPage, isShiftKey } from "./shortcuts";
import { showToast } from "./toasts";

type Notice = { text: string; tone: "busy" | "ok" | "warning" | "error" };

const NOTICE_COLOUR: Record<Notice["tone"], string> = {
  busy: "text-fg-muted",
  ok: "text-fg-muted",
  warning: "text-warning",
  error: "text-danger",
};
const NOTICE_MS = { ok: 4_000, warning: 10_000 };

/** How tall the list of projects gets, where there is room for it. */
const LIST_HEIGHT = 224;

type Room = { above: boolean; height: number };

/** Where the list of projects fits: under the field, or over it close to the bottom. */
function roomFor(field: HTMLElement): Room {
  const box = field.getBoundingClientRect();
  // On a phone the keyboard takes half of the window. This is what is left of it.
  const view = window.visualViewport;
  const top = view?.offsetTop ?? 0;
  const below = top + (view?.height ?? window.innerHeight) - box.bottom - 12;
  const above = box.top - top - 12;
  const flip = below < LIST_HEIGHT && above > below;
  return { above: flip, height: Math.min(LIST_HEIGHT, flip ? above : below) };
}

export function AddTaskRow({
  floating = false,
}: {
  /** For the views without a task list: over the page, and only there when called. */
  floating?: boolean;
}) {
  const router = useRouter();
  const projects = useProjectPicklist();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [chosen, setChosen] = useState<NotionProjectOption | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [highlight, setHighlight] = useState(-1);
  const [dismissed, setDismissed] = useState(false);
  const [room, setRoom] = useState<Room>({ above: false, height: LIST_HEIGHT });
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  /** What had the focus before, to give it back on Escape. */
  const cameFrom = useRef<Element | null>(null);

  const suggestions = dismissed ? [] : suggestProjects(value, projects);
  // Not once its name has been edited out of the text again.
  const project = chosen && value.includes(mentionOf(chosen.title)) ? chosen : null;

  const openForm = useCallback(() => {
    if (inputRef.current) {
      inputRef.current.focus();
      return;
    }
    cameFrom.current = document.activeElement;
    setNotice(null);
    setOpen(true);
  }, []);

  const close = () => {
    setOpen(false);
    setValue("");
    setChosen(null);
  };

  useEffect(() => {
    const onShortcut = (e: Event) => {
      if ((e as CustomEvent<{ type?: string }>).detail?.type === "new-task") openForm();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!isForPage(e) || !isShiftKey(e, "n")) return;
      e.preventDefault();
      openForm();
    };
    window.addEventListener("dashboard-shortcut", onShortcut);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("dashboard-shortcut", onShortcut);
      window.removeEventListener("keydown", onKey);
    };
  }, [openForm]);

  useEffect(() => {
    if (!notice || notice.tone === "busy" || notice.tone === "error") return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS[notice.tone]);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const choose = (picked: NotionProjectOption) => {
    setValue(completeMention(value, picked.title));
    setChosen(picked);
    setHighlight(-1);
  };

  const add = async (text: string, to: NotionProjectOption | null) => {
    setNotice({ text: `Adding ${quote(text)}…`, tone: "busy" });
    const result = await quickAddAction(text, {
      notionProjectPageId: to?.id ?? null,
      notionProjectTitle: to?.title ?? null,
    });
    if (result.ok) {
      const summary = result.summary ?? "Added";
      setNotice(
        result.warning
          ? { text: `${summary}. ${result.warning}`, tone: "warning" }
          : { text: summary, tone: "ok" },
      );
      router.refresh();
    } else if (inputRef.current?.value === "") {
      setValue(text);
      setChosen(to);
      setNotice({ text: result.error, tone: "error" });
    } else {
      // The next one is in the field by now, or the field is gone.
      setNotice(null);
      showToast({
        tone: "error",
        message: `Couldn't add ${quote(text)}. ${result.error}`,
        action: { label: "Try again", run: () => void add(text, to) },
      });
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = value.trim();
    if (!text) return;
    // Empty at once: the next one can be typed while this one is being saved.
    setValue("");
    setChosen(null);
    void add(text, project);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (suggestions.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const last = suggestions.length - 1;
        setHighlight(
          e.key === "ArrowDown"
            ? highlight >= last
              ? 0
              : highlight + 1
            : highlight <= 0
              ? last
              : highlight - 1,
        );
        return;
      }
      // Enter takes one only after the arrows have picked it. Otherwise it adds
      // the task with the mention as typed, which can be a project in Todoist.
      const picked =
        e.key === "Tab" && !e.shiftKey
          ? suggestions[Math.max(highlight, 0)]
          : e.key === "Enter"
            ? suggestions[highlight]
            : undefined;
      if (picked) {
        e.preventDefault();
        choose(picked);
        return;
      }
      if (e.key === "Escape") {
        // The first one only puts the list away.
        e.preventDefault();
        setDismissed(true);
        return;
      }
    }
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      const back = cameFrom.current;
      requestAnimationFrame(() => {
        const target =
          back instanceof HTMLElement && back.isConnected && back !== document.body
            ? back
            : buttonRef.current;
        target?.focus();
      });
    }
  };

  if (!open) {
    if (floating) return null;
    return (
      <button ref={buttonRef} type="button" onClick={openForm} className={LIST_BUTTON}>
        <span aria-hidden className="w-[18px] text-center text-[14px] leading-none">
          +
        </span>
        Add task
        {notice ? (
          <span className={cn("min-w-0 truncate", NOTICE_COLOUR[notice.tone])}>{notice.text}</span>
        ) : (
          <kbd className="rounded border border-border px-1 font-mono text-[10px] pointer-coarse:hidden">
            ⇧N
          </kbd>
        )}
      </button>
    );
  }

  return (
    <form
      onSubmit={submit}
      className={
        floating
          ? "fixed inset-x-4 top-20 z-40 mx-auto max-w-xl rounded-lg border border-border-strong bg-bg-elevated p-3 shadow-lg"
          : "px-5 py-2"
      }
    >
      <div className="relative">
        <div className="flex items-center gap-2 rounded-md border border-border-strong bg-bg-elevated px-2 transition-colors focus-within:border-fg-subtle">
          <span aria-hidden className="text-[14px] leading-none text-fg-subtle">
            +
          </span>
          <input
            autoFocus
            ref={inputRef}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setHighlight(-1);
              setDismissed(false);
              if (notice?.tone === "error") setNotice(null);
              setRoom(roomFor(e.target));
            }}
            onKeyDown={onKeyDown}
            onBlur={(e) => {
              // Switching to another window takes the focus too, but means to come back.
              if (document.activeElement === e.currentTarget) return;
              if (!value.trim()) close();
            }}
            placeholder="e.g. Call Sam tomorrow 9am @project"
            aria-label="New task"
            aria-describedby={`${id}-note`}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={suggestions.length > 0}
            aria-controls={`${id}-projects`}
            aria-activedescendant={highlight >= 0 ? `${id}-${highlight}` : undefined}
            autoComplete="off"
            enterKeyHint="send"
            className="h-8 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-fg-subtle"
          />
          {value.trim() && (
            <button
              type="submit"
              // Keeps the focus in the field, for the next one.
              onMouseDown={(e) => e.preventDefault()}
              className="tap-area text-[11px] font-medium text-fg-muted hover:text-fg"
            >
              Add
            </button>
          )}
        </div>

        {suggestions.length > 0 && (
          <ul
            id={`${id}-projects`}
            role="listbox"
            aria-label="Notion projects"
            style={{ maxHeight: room.height }}
            className={cn(
              "absolute inset-x-0 z-10 overflow-y-auto rounded-md border border-border-strong bg-bg-elevated p-1 shadow-md",
              room.above ? "bottom-full mb-1" : "top-full mt-1",
            )}
          >
            {suggestions.map((option, index) => (
              <li
                key={option.id}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === highlight}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(option)}
                onMouseMove={() => setHighlight(index)}
                className={cn(
                  "cursor-pointer truncate rounded px-2 py-1.5 text-[12px] pointer-coarse:py-2.5",
                  index === highlight && "bg-pill-bg",
                )}
              >
                {option.title}
              </li>
            ))}
          </ul>
        )}
      </div>
      <p
        id={`${id}-note`}
        aria-live="polite"
        className={cn("mt-1 text-[11px]", notice ? NOTICE_COLOUR[notice.tone] : "text-fg-subtle")}
      >
        {notice?.text ?? "Dates and times, p1 to p4 and @projects are read from the text."}
      </p>
    </form>
  );
}
