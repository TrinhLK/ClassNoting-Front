import type { Meeting } from "./db";

export function meetingExtensionSessionId(meeting: Pick<Meeting, "id" | "extensionSessionId">) {
  const id = meeting.extensionSessionId ?? /^ext_([\w-]+)$/.exec(meeting.id)?.[1];
  return id && /^[\w-]{1,160}$/.test(id) ? id : undefined;
}
