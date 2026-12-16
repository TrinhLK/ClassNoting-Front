import SharedViewer from "./SharedViewer";
import { loadTranscriptWindow } from "@/app/lib/meeting-content";
import { canViewSharedMeeting, findSharedMeeting } from "@/app/lib/shared-meeting-access";
import { buildSharePreview, SHARE_PREVIEW_SECONDS } from "@/app/lib/share-preview";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" } as const;

async function SharePreview({ token }: { token: string }) {
  try {
    const meeting = await findSharedMeeting(token, [
      "title", "speakers", "contentPaged", "contentGeneration", "contentIndex", "sharePreview",
    ]);
    if (!meeting || !(await canViewSharedMeeting(meeting.userId))) return null;
    const rows = meeting.sharePreview && meeting.sharePreview.generation === meeting.contentGeneration
      ? meeting.sharePreview.rows
      : meeting.contentPaged
        ? buildSharePreview(await loadTranscriptWindow(meeting, 0, SHARE_PREVIEW_SECONDS))
        : buildSharePreview((await findSharedMeeting(token, ["segments"]))?.segments ?? []);
    const speakerNames = new Map(meeting.speakers?.map(speaker => [speaker.id, speaker.name]));
    return (
      <main className="mx-auto max-w-3xl px-4 py-5 sm:px-8" data-share-preview>
        <h1 className="break-words text-xl font-bold text-slate-900 sm:text-2xl">{meeting.title}</h1>
        {!!rows.length && (
          <ol className="mt-4 space-y-3">
            {rows.map(row => (
              <li key={row.id} className="rounded-xl border border-slate-200 bg-white px-4 py-3">
                <p className="text-xs font-medium text-slate-600">
                  {formatTime(row.start)} · {speakerNames.get(row.speakerId) || "Chưa xác định"}
                </p>
                <p className="mt-1 break-words text-slate-900" data-share-preview-text>{row.text}</p>
              </li>
            ))}
          </ol>
        )}
      </main>
    );
  } catch {
    // The regular viewer can still retry the share API if the preview read fails.
    return null;
  }
}

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60);
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

export default async function SharedMeetingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const endpoint = `/api/share/${encodeURIComponent(id)}?view=initial`;
  return (
    <>
      <link rel="preload" as="fetch" href={endpoint} crossOrigin="anonymous" />
      <SharedViewer key={id} token={id} preview={await SharePreview({ token: id })} />
    </>
  );
}
