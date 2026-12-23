import { useEffect, useState } from "react";
import { format } from "date-fns";

// The home screen's wishes, written fresh for each date on the server
// (supabase/functions/daily-wishes) and kept on the device for the day.

export const WISH_COUNT = 5;
const CACHE_KEY = "daily-wishes";

const isWishes = (w: unknown): w is string[] =>
  Array.isArray(w) && w.length === WISH_COUNT && w.every(x => typeof x === "string");

function cached(day: string): string[] | null {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
    return saved?.day === day && isWishes(saved.wishes) ? saved.wishes : null;
  } catch {
    return null;
  }
}

export async function fetchDailyWishes(day: string): Promise<string[] | null> {
  try {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/daily-wishes`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY },
      body: JSON.stringify({ day }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return null;
    const wishes = (await response.json())?.wishes;
    if (!isWishes(wishes)) return null;
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ day, wishes }));
    } catch { /* storage full or blocked: fetched again next time */ }
    return wishes;
  } catch {
    return null;
  }
}

/** Today's wishes by the traveler's own calendar: undefined while loading, null
 *  if there are none to show. The day is set once, so the list never changes
 *  under someone mid-form. */
export function useDailyWishes(): string[] | null | undefined {
  const [day] = useState(() => format(new Date(), "yyyy-MM-dd"));
  const [wishes, setWishes] = useState<string[] | null | undefined>(() => cached(day) ?? undefined);
  useEffect(() => {
    if (cached(day)) return;
    let live = true;
    void fetchDailyWishes(day).then(w => { if (live) setWishes(w); });
    return () => { live = false; };
  }, [day]);
  return wishes;
}
