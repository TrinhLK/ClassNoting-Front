import { doc, getDocFromServer } from "firebase/firestore";
import { auth, db } from "../firebase";
import { MEETING_STATUS } from "../constants";
import type { Meeting } from "./meetingDb";

const listFields = [
  "title", "createdAt", "duration", "status", "isDeleted", "isMinuteOnly", "audioUrl",
  "recordingDraftId", "recordingSavedAt", "extensionSessionId", "summaryProgress", "errorMessage",
  "contentPaged",
] satisfies (keyof Meeting)[];

type FirestoreValue = {
  stringValue?: string;
  integerValue?: string | number;
  doubleValue?: number;
  booleanValue?: boolean;
  mapValue?: { fields?: Record<string, FirestoreValue> };
  arrayValue?: { values?: FirestoreValue[] };
};

type QueryRow = {
  document?: { name: string; fields?: Record<string, FirestoreValue> };
};

function readValue(value: FirestoreValue): unknown {
  if (value.mapValue) {
    return Object.fromEntries(Object.entries(value.mapValue.fields ?? {})
      .map(([key, child]) => [key, readValue(child)]));
  }
  if (value.arrayValue) return (value.arrayValue.values ?? []).map(readValue);
  return value.stringValue ?? value.doubleValue ?? value.booleanValue
    ?? (value.integerValue === undefined ? null : Number(value.integerValue));
}

async function readProjectedDocuments(uid: string, structuredQuery: object, signal: AbortSignal) {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) throw new Error("Account changed");
  const token = await user.getIdToken();
  if (signal.aborted || auth.currentUser?.uid !== uid) throw new Error("Account changed");
  const project = encodeURIComponent(db.app.options.projectId ?? "");
  const response = await fetch(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents:runQuery`, {
    method: "POST",
    cache: "no-store",
    credentials: "omit",
    signal,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!response.ok) throw new Error(`List query failed (${response.status})`);
  const rows = await response.json() as QueryRow[];
  return rows.flatMap(({ document }) => {
    if (!document) return [];
    const fields = Object.fromEntries(Object.entries(document.fields ?? {}).map(([key, value]) => [key, readValue(value)]));
    return [{ fields, id: document.name.slice(document.name.lastIndexOf("/") + 1) }];
  });
}

export async function readDashboardMeetings(uid: string, signal: AbortSignal, view: "dashboard" | "minutes" | "tasks" = "dashboard"): Promise<Meeting[]> {
  const fields = view === "dashboard" ? listFields
    : view === "minutes" ? ["title", "createdAt", "duration", "status", "summary", "isDeleted", "folderId"]
      : ["title", "createdAt", "status", "isDeleted", "actionItems", "actionStatus"];
  const rows = await readProjectedDocuments(uid, {
    from: [{ collectionId: "meetings" }],
    select: { fields: fields.map(fieldPath => ({ fieldPath })) },
    where: { fieldFilter: { field: { fieldPath: "userId" }, op: "EQUAL", value: { stringValue: uid } } },
  }, signal);
  return rows.map(({ fields, id }) => ({
      title: "", duration: 0, createdAt: 0, isDeleted: false, status: MEETING_STATUS.TRANSCRIBED,
      ...fields, id, userId: uid, segments: [], speakers: [],
  })).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

export async function readSavedMeeting(id: string): Promise<Meeting | undefined> {
  const snapshot = await getDocFromServer(doc(db, "meetings", id));
  if (snapshot.exists() && !snapshot.metadata?.hasPendingWrites) {
    return { ...snapshot.data(), id: snapshot.id } as Meeting;
  }
}
