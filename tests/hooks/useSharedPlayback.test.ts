import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useMeetingPlayback, useSharedPlayback } from "@/app/hooks/useSharedPlayback";
import { mockMeeting, mockSegment } from "@/tests/helpers/fixtures";

afterEach(() => vi.unstubAllGlobals());

it("uses the preloaded window and fetches each extra window or tab only when requested", async () => {
  const opening = mockSegment({ id: "first", start: 0, end: 9 });
  const later = mockSegment({ id: "later", start: 700, end: 704 });
  const fetch = vi.fn(async (url: string) => Response.json(url.includes("transcript")
    ? { segments: [later] } : { chatMessages: [] }));
  vi.stubGlobal("fetch", fetch);
  const meeting = { ...mockMeeting({ segments: [opening] }),
    sharedPlayback: { pageCount: 3, chatCount: 28, participantCount: 48 } };
  const { result } = renderHook(() => useSharedPlayback("token", meeting));

  expect(result.current.transcript?.data?.segments).toEqual([opening]);
  expect(fetch).not.toHaveBeenCalled();
  act(() => {
    result.current.selectPage(1);
    result.current.selectPage(1);
  });
  await waitFor(() => expect(result.current.transcript?.data?.segments).toEqual([later]));
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/share/token?view=transcript&page=1", expect.anything());
  act(() => result.current.selectPage(0));
  expect(result.current.transcript?.data?.segments).toEqual([opening]);

  act(() => result.current.loadChat());
  await waitFor(() => expect(result.current.chat?.status).toBe("ready"));
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/share/token?view=transcript&page=1",
    "/api/share/token?view=chat",
  ]);
});

it("retries a failed window without reloading the first one", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockResolvedValueOnce(Response.json({ segments: [] }));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useSharedPlayback("token", {
    ...mockMeeting(),
    sharedPlayback: { pageCount: 2, chatCount: 0, participantCount: 0 },
  }));
  act(() => result.current.selectPage(1));
  await waitFor(() => expect(result.current.transcript?.status).toBe("error"));
  act(() => result.current.selectPage(1));
  await waitFor(() => expect(result.current.transcript?.status).toBe("ready"));
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("keeps the owner's preview visible during lazy loading and retry", async () => {
  const preview = mockSegment({ id: "preview", start: 3, end: 3 });
  const firstPage = [mockSegment({ id: "full", start: 3, end: 17 })];
  const fetchSection = vi.fn()
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockResolvedValueOnce(Response.json({ segments: firstPage }));
  const { result } = renderHook(() => useMeetingPlayback([preview],
    { pageCount: 6, chatCount: null, participantCount: null, firstPagePreview: true }, fetchSection));
  expect(result.current.transcript?.data?.segments).toEqual([preview]);
  await waitFor(() => expect(result.current.transcript?.status).toBe("error"));
  expect(result.current.transcript?.data?.segments).toEqual([preview]);
  act(() => result.current.selectPage(0));
  await waitFor(() => expect(result.current.transcript?.data?.segments).toEqual(firstPage));
  expect(fetchSection.mock.calls.map(([query]) => query)).toEqual(["view=transcript&page=0", "view=transcript&page=0"]);
});
