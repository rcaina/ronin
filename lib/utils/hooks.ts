"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  parseMonthKey,
  toMonthKey,
  type MonthKey,
} from "@/lib/utils/budget-month";
import { getScheduledCutoff } from "@/lib/utils/scheduled";

/**
 * `useState` that persists its value to `localStorage`, read back on next
 * visit. SSR-safe: the lazy initializer only touches `window`/`localStorage`
 * when running in the browser, so it's safe to call from `"use client"`
 * pages rendered on the server first.
 *
 * `isValid` guards against corrupt/stale/foreign values in storage (e.g. an
 * old enum member that no longer exists) — when it returns false the
 * `defaultValue` is used instead.
 */
export const useLocalStorageState = <T>(
  key: string,
  defaultValue: T,
  isValid: (value: unknown) => value is T,
): [T, (value: T) => void] => {
  const [value, setValue] = useState<T>(() => {
    if (typeof window === "undefined") return defaultValue;
    try {
      const stored = window.localStorage.getItem(key);
      if (stored === null) return defaultValue;
      const parsed: unknown = JSON.parse(stored);
      return isValid(parsed) ? parsed : defaultValue;
    } catch {
      return defaultValue;
    }
  });

  const setPersistedValue = useCallback(
    (next: T) => {
      setValue(next);
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(key, JSON.stringify(next));
        } catch {
          // Ignore write failures (e.g. private browsing storage limits).
        }
      }
    },
    [key],
  );

  return [value, setPersistedValue];
};

export const useDebounce = <T>(value: T, delay: number): T => {
  const [debouncedValue, setDebouncedValue] = useState<T>(value);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedValue(value);
    }, delay);

    return () => {
      clearTimeout(handler);
    };
  }, [value, delay]);

  return debouncedValue;
};

// Reference count so stacked/sequential modals don't unlock the page while
// another is still open. The "original" values are captured by whichever modal
// acquires the first lock and restored by whichever releases the last one.
let scrollLockCount = 0;
let originalBodyOverflow = "";
let originalHtmlOverflow = "";
let originalBodyPaddingRight = "";

/**
 * Locks scrolling on the page body while `locked` is true.
 *
 * This is what stops touch scrolls from "chaining" to the page behind an open
 * modal on mobile (the glitchy "background scrolls instead of the modal" bug).
 * Pair it with `overflow-y-auto overscroll-contain` on the modal's own scroll
 * container so the modal scrolls but the page underneath stays put.
 */
export const useLockBodyScroll = (locked: boolean): void => {
  useEffect(() => {
    if (!locked) return;

    const { body, documentElement: html } = document;

    if (scrollLockCount === 0) {
      // Compensate for the scrollbar that disappears when we hide overflow so
      // the layout behind the backdrop doesn't shift (desktop only; mobile
      // scrollbars are overlaid and report width 0).
      const scrollbarWidth = window.innerWidth - html.clientWidth;

      originalBodyOverflow = body.style.overflow;
      originalHtmlOverflow = html.style.overflow;
      originalBodyPaddingRight = body.style.paddingRight;

      body.style.overflow = "hidden";
      html.style.overflow = "hidden";
      if (scrollbarWidth > 0) {
        body.style.paddingRight = `${scrollbarWidth}px`;
      }
    }
    scrollLockCount += 1;

    return () => {
      scrollLockCount -= 1;
      if (scrollLockCount === 0) {
        body.style.overflow = originalBodyOverflow;
        html.style.overflow = originalHtmlOverflow;
        body.style.paddingRight = originalBodyPaddingRight;
      }
    };
  }, [locked]);
};

/**
 * The budget page's `?month=` (current UTC month when absent or malformed)
 * and a setter that replaces it in the URL.
 */
export const useBudgetMonth = (): [MonthKey, (month: MonthKey) => void] => {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const month =
    parseMonthKey(searchParams.get("month")) ?? toMonthKey(new Date());

  const setMonth = useCallback(
    (next: MonthKey) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("month", next);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  return [month, setMonth];
};

const INCLUDE_SCHEDULED_KEY = "includeScheduled";
const includeScheduledListeners = new Set<() => void>();
// Holds the choice for this page load when storage is blocked (private mode).
let includeScheduledFallback = false;

const readIncludeScheduled = (): boolean => {
  try {
    return window.localStorage.getItem(INCLUDE_SCHEDULED_KEY) === "true";
  } catch {
    return includeScheduledFallback;
  }
};

const subscribeIncludeScheduled = (onChange: () => void) => {
  includeScheduledListeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    includeScheduledListeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
};

/**
 * Whether future-dated (scheduled) transactions count toward totals. One
 * per-device switch shared by every page; off by default.
 */
export const useIncludeScheduled = (): [boolean, (next: boolean) => void] => {
  const includeScheduled = useSyncExternalStore(
    subscribeIncludeScheduled,
    readIncludeScheduled,
    () => false,
  );
  const setIncludeScheduled = useCallback((next: boolean) => {
    includeScheduledFallback = next;
    try {
      window.localStorage.setItem(INCLUDE_SCHEDULED_KEY, String(next));
    } catch {
      // Storage blocked: readIncludeScheduled falls back to the in-memory value.
    }
    includeScheduledListeners.forEach((listener) => listener());
  }, []);
  return [includeScheduled, setIncludeScheduled];
};

/** The scheduled cutoff while scheduled rows are excluded, `null` while included. */
export const useScheduledCutoff = (): Date | null => {
  const [includeScheduled] = useIncludeScheduled();
  const cutoffIso = includeScheduled
    ? null
    : getScheduledCutoff().toISOString();
  return useMemo(() => (cutoffIso ? new Date(cutoffIso) : null), [cutoffIso]);
};
