import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDailyWishes } from "./dailyWishes";

const five = ["A", "B", "C", "D", "E"];
beforeEach(() => localStorage.clear());
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const respond = (body: unknown, status = 200) => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

it("asks once a day, for the traveler's own date", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 22, 23, 30) });
  const fetchMock = respond({ wishes: five });
  const first = renderHook(() => useDailyWishes());
  expect(first.result.current).toBeUndefined();
  await waitFor(() => expect(first.result.current).toEqual(five));
  expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ day: "2026-12-22" });

  expect(renderHook(() => useDailyWishes()).result.current).toEqual(five);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  vi.setSystemTime(new Date(2026, 11, 23, 0, 30));
  const next = renderHook(() => useDailyWishes());
  expect(next.result.current).toBeUndefined();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
});

it("has nothing to show when the wishes can't be loaded", async () => {
  respond({ error: "Failed" }, 500);
  const { result } = renderHook(() => useDailyWishes());
  await waitFor(() => expect(result.current).toBeNull());
});
