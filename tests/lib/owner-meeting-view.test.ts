import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/app/lib/firebase", () => ({ auth: {} }));
import { fetchOwnerSection, readOwnerMeetingView } from "@/app/lib/db/owner-meeting-view";
import type { User } from "firebase/auth";

afterEach(() => vi.unstubAllGlobals());
const user = (uid: string) => ({ uid, getIdToken: async () => "token" }) as unknown as User;
const signal = () => new AbortController().signal;

function stubServer(preview: boolean) {
  const fetch = vi.fn(async (url: string) =>
    Response.json(
      url.includes("view=initial")
        ? {
            id: "m",
            status: "completed",
            segments: [],
            playback: { pageCount: 19, firstPagePreview: preview },
          }
        : { segments: [{ id: "s1" }] },
    ),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const urls = (fetch: ReturnType<typeof stubServer>) =>
  fetch.mock.calls.map(([url]) => url.split("?")[1]);

it("asks for the first transcript window together with the view when the list says it is paged", async () => {
  const fetch = stubServer(true);
  const view = readOwnerMeetingView(user("a"), "m", false, { contentPaged: true });
  await Promise.resolve();
  await Promise.resolve();
  expect(urls(fetch)).toEqual(["view=transcript&page=0", "view=initial"]);
  await view;
  const page = await fetchOwnerSection(user("a"), "m", "view=transcript&page=0", signal());
  expect(await page.json()).toEqual({ segments: [{ id: "s1" }] });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("starts the first window as soon as the view reports only a preview", async () => {
  const fetch = stubServer(true);
  await readOwnerMeetingView(user("b"), "m");
  expect(urls(fetch)).toEqual(["view=initial", "view=transcript&page=0"]);
  await fetchOwnerSection(user("b"), "m", "view=transcript&page=0", signal());
  // A later request for the same window is fresh, not a stale copy.
  await fetchOwnerSection(user("b"), "m", "view=transcript&page=0", signal());
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("does not ask for a separate first window when the view already holds it", async () => {
  const fetch = stubServer(false);
  await readOwnerMeetingView(user("c"), "m");
  expect(urls(fetch)).toEqual(["view=initial"]);
});
