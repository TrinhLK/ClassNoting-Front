import { doc, getDocFromServer } from "firebase/firestore";
import { auth, db } from "../firebase";
import { MEETING_STATUS } from "../constants";
import type { Meeting } from "./meetingDb";

const listFields = [
  "title", "createdAt", "duration", "status", "isDeleted", "isMinuteOnly", "audioUrl",
  "recordingDraftId", "recordingSavedAt", "extensionSessionId", "summaryProgress", "errorMessage",
] satisfies (keyof Meeting)[];

type FirestoreValue = {
  stringValue?: string;
  integerValue?: string | number;
  doubleValue?: number;
  booleanValue?: boolean;
  mapValue?: { fields?: Record<string, FirestoreValue> };
};

type QueryRow = {
  document?: { name: string; fields?: Record<string, FirestoreValue> };
};

function readValue(value: FirestoreValue): unknown {
  if (value.mapValue) {
    return Object.fromEntries(Object.entries(value.mapValue.fields ?? {})
      .map(([key, child]) => [key, readValue(child)]));
  }
  return value.stringValue ?? value.doubleValue ?? value.booleanValue
    ?? (value.integerValue === undefined ? null : Number(value.integerValue));
}

export async function readDashboardMeetings(uid: string, signal: AbortSignal): Promise<Meeting[]> {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) throw new Error("Dashboard account changed");
  const token = await user.getIdToken();
  if (signal.aborted || auth.currentUser?.uid !== uid) throw new Error("Dashboard account changed");
  const project = encodeURIComponent(db.app.options.projectId ?? "");
  const response = await fetch(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents:runQuery`, {
    method: "POST",
    cache: "no-store",
    credentials: "omit",
    signal,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "meetings" }],
        select: { fields: listFields.map(fieldPath => ({ fieldPath })) },
        where: { fieldFilter: { field: { fieldPath: "userId" }, op: "EQUAL", value: { stringValue: uid } } },
      },
    }),
  });
  if (!response.ok) throw new Error(`Dashboard query failed (${response.status})`);
  const rows = await response.json() as QueryRow[];
  return rows.flatMap(({ document }) => {
    if (!document) return [];
    const data = document.fields ?? {};
    const fields = Object.fromEntries(listFields.filter(field => data[field])
      .map(field => [field, readValue(data[field])])) as Partial<Pick<Meeting, typeof listFields[number]>>;
    return [{
      title: "", duration: 0, createdAt: 0, isDeleted: false, status: MEETING_STATUS.TRANSCRIBED,
      ...fields, id: document.name.slice(document.name.lastIndexOf("/") + 1), userId: uid, segments: [], speakers: [],
    }];
  });
}

export async function readSavedMeeting(id: string): Promise<Meeting | undefined> {
  const snapshot = await getDocFromServer(doc(db, "meetings", id));
  if (snapshot.exists() && !snapshot.metadata?.hasPendingWrites) {
    return { ...snapshot.data(), id: snapshot.id } as Meeting;
  }
}
