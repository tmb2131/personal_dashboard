"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";

/**
 * How someone left the dashboard: the view they were on, what they folded away.
 *
 * It lives in localStorage, which keeps other tabs in step, with a copy in a
 * cookie. The server can only read the cookie, and without it every visit began
 * on the default view and jumped to the right one a moment later.
 *
 * Reading localStorage inside a `useState` initialiser looks like it works, but
 * the client's first render has to match what the server drew. `useSyncExternalStore`
 * has a dedicated server snapshot for that, and swaps in the stored value
 * immediately after.
 */

/** What the server found in the cookies, by storage key. */
export const SavedStateContext = createContext<Readonly<Record<string, string>>>({});

const COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;
/** Browsers drop a cookie over 4 KB, which would leave the previous one standing. */
const COOKIE_MAX_LENGTH = 3_500;

function writeCookie(key: string, raw: string) {
  const value = encodeURIComponent(raw);
  const fits = value.length <= COOKIE_MAX_LENGTH;
  document.cookie = `${key}=${fits ? value : ""}; path=/; max-age=${fits ? COOKIE_MAX_AGE_S : 0}; samesite=lax`;
}

export type Codec<T> = {
  /** Return null for anything unrecognised so the fallback applies. */
  decode: (raw: string) => T | null;
  encode: (value: T) => string;
};

/** One of a fixed set of words, stored as it is. */
export function wordCodec<T extends string>(words: readonly T[]): Codec<T> {
  return {
    decode: (raw) => words.find((word) => word === raw) ?? null,
    encode: (value) => value,
  };
}

/** Legacy "1"/"0" encoding, kept so stored preferences survive. */
export const flagCodec: Codec<boolean> = {
  decode: (raw) => (raw === "1" ? true : raw === "0" ? false : null),
  encode: (value) => (value ? "1" : "0"),
};

export function jsonCodec<T>(isValid: (value: unknown) => value is T): Codec<T> {
  return {
    decode: (raw) => {
      try {
        const parsed: unknown = JSON.parse(raw);
        return isValid(parsed) ? parsed : null;
      } catch {
        return null;
      }
    },
    encode: (value) => JSON.stringify(value),
  };
}

const listenersByKey = new Map<string, Set<() => void>>();

/** Keeps getSnapshot referentially stable — without it, decoded objects would
 *  be new on every call and re-render forever. */
const snapshotCache = new Map<string, { raw: string; value: unknown }>();

/** Choices that could not be stored (private mode, quota): they last until the page closes. */
const unstored = new Map<string, unknown>();

function notify(key: string) {
  for (const listener of listenersByKey.get(key) ?? []) listener();
}

function read<T>(key: string, fallback: T, codec: Codec<T>): T {
  if (unstored.has(key)) return unstored.get(key) as T;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    return fallback;
  }
  if (raw === null) return fallback;

  const cached = snapshotCache.get(key);
  if (cached?.raw === raw) return cached.value as T;
  const value = codec.decode(raw) ?? fallback;
  snapshotCache.set(key, { raw, value });
  return value;
}

export function usePersistedState<T>(
  key: string,
  fallback: T,
  codec: Codec<T>,
): [T, (next: T | ((current: T) => T)) => void] {
  const subscribe = useCallback(
    (callback: () => void) => {
      const set = listenersByKey.get(key) ?? new Set<() => void>();
      set.add(callback);
      listenersByKey.set(key, set);

      const onStorage = (e: StorageEvent) => {
        if (e.key === key) callback();
      };
      window.addEventListener("storage", onStorage);

      return () => {
        set.delete(callback);
        window.removeEventListener("storage", onStorage);
      };
    },
    [key],
  );

  const saved = useContext(SavedStateContext)[key];
  const getSnapshot = useCallback(() => read(key, fallback, codec), [key, fallback, codec]);
  // Decoded once: a snapshot has to be the same object every time it is asked for.
  const onServer = useMemo(
    () => (saved === undefined ? null : codec.decode(saved)) ?? fallback,
    [saved, fallback, codec],
  );
  const getServerSnapshot = useCallback(() => onServer, [onServer]);

  const value = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  // Bring the cookie up to date with what was stored before there was one, or
  // by a tab that the server has not heard from.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null && raw !== saved) writeCookie(key, raw);
    } catch {
      // Storage unavailable: there is nothing to copy.
    }
  }, [key, saved]);

  const setValue = useCallback(
    (change: T | ((current: T) => T)) => {
      const next =
        change instanceof Function ? change(read(key, fallback, codec)) : change;
      const raw = codec.encode(next);
      try {
        window.localStorage.setItem(key, raw);
        unstored.delete(key);
      } catch {
        unstored.set(key, next);
      }
      writeCookie(key, raw);
      notify(key);
    },
    [key, fallback, codec],
  );

  return [value, setValue];
}
