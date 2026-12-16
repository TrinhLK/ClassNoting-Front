import SharedViewer from "./SharedViewer";

export default async function SharedMeetingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const endpoint = `/api/share/${encodeURIComponent(id)}?view=initial`;
  return (
    <>
      <link rel="preload" as="fetch" href={endpoint} crossOrigin="anonymous" />
      <SharedViewer key={id} token={id} />
    </>
  );
}
