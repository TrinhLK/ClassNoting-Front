import { auth as meetingAuth } from "../firebase";
import { db } from "../firebase";
import {
  collection, doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc,
  query, where, limit, onSnapshot, runTransaction,
  type QueryConstraint, type QueryDocumentSnapshot
} from "firebase/firestore";
import { Segment, Speaker, ChatMessage, MeetingParticipant, RAW_TRANSCRIPT_FILE, RAW_SUMMARY_FILE } from "../mockData";
export type { Segment, Speaker, ChatMessage, MeetingParticipant };
import type { ChatStats } from "../chat-stats";
import { parseTranscriptFile } from "../parser";
import { MeetingTemplate } from "../templates";
import { MEETING_STATUS, MeetingStatus, ActionItemStatus } from "../constants";
import { deleteFieldValue } from "../utils/firestore";
import { meetingExtensionSessionId } from "../meeting-extension";

export interface TaskItem {
  completed?: boolean;
  completedAt?: number | null;
  id: number;
  task: string;
  assigneeName: string;
  department?: string;
  team?: string;
  email: string[];
  deadline: string;
}

export interface Meeting {
  extensionSessionId?: string;
  recordingDraftId?: string;
  recordingSavedAt?: number;
  attendanceObservations?: import("../attendance").AttendanceObservation[];
  contentPaged?: boolean;
  summaryNeedsReview?: boolean;
  speakerNamingFingerprint?: string;
  refinement?: { status: string; jobId?: string; error?: string };
  id: string;
  userId: string;
  jobId?: string;
  jobStartedAt?: number;
  title: string;
  createdAt: number;
  duration: number;
  audioUrl?: string;
  segments: Segment[];
  speakers: Speaker[];
  summary?: string;
  summaryProgress?: import("../summary-progress").SummaryProgress;
  summaryWordPlan?: {summaryHash:string;templatePath:string;formatVersion:4|5|6|7;replacements:import('../docx/paragraphPlan').ParagraphReplacement[]};
  summaryWordTemplate?: import("../docx/wordTemplate").WordSource;
  summaryDocx?: import("../docx/wordTemplate").WordSource & { summaryHash: string; templatePath: string; formatVersion?: number };
  status: MeetingStatus;
  isDeleted: boolean;
  errorMessage?: string;
  actionItems?: TaskItem[];
  actionStatus?: ActionItemStatus;
  isMinuteOnly?: boolean;
  language?: "vi" | "en";
  folderId?: string | null;
  shareToken?: string;
  objectives?: string;
  // --- Meeting-bot (Ghi chú cuộc họp Google Meet) ---
  meetingUrl?: string;
  provider?: import("../meeting-links").MeetingProvider;
  botId?: string;
  participants?: MeetingParticipant[];
  chatMessages?: ChatMessage[];
  /** Raw diarization payload từ MeetingBaas (dùng cho hybrid transcribe pipeline) */
  diarization?: unknown;
  /** Nguồn tạo biên bản: bot / extension / upload / live. */
  source?: "bot" | "extension" | "upload" | "live";
  /** Thống kê tương tác khung chat (extension/bot). */
  chatStats?: ChatStats;
}

const COLLECTION_NAME = "meetings";

const stripUndefined = (obj: Record<string, unknown>): Record<string, unknown> => {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined)
  );
};

export async function hydrateMeeting(meeting: Meeting, shareToken?: string): Promise<Meeting> {
  if (!meeting.contentPaged && (shareToken || !meetingExtensionSessionId(meeting))) return meeting;
  try {
    const token = shareToken ? undefined : await meetingAuth.currentUser?.getIdToken();
    const res = await fetch(`/api/meetings/${encodeURIComponent(meeting.id)}/content${shareToken ? `?shareToken=${encodeURIComponent(shareToken)}` : ""}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error("Không thể tải đầy đủ nội dung cuộc họp");
    return { ...meeting, ...await res.json() };
  } catch (error) {
    if (meeting.contentPaged) throw error;
    return meeting;
  }
}

export const saveMeeting = async (meeting: Meeting) => {
  if (meeting.contentPaged) {
    const token = await meetingAuth.currentUser?.getIdToken();
    const res = await fetch(`/api/meetings/${encodeURIComponent(meeting.id)}/content`, { method: "PUT", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(meeting) });
    if (!res.ok) throw new Error("Không thể lưu nội dung cuộc họp");
    return;
  }
  try {
    const docRef = doc(db, COLLECTION_NAME, meeting.id);
    const cleanData = structuredClone(meeting) as unknown as Record<string, unknown>;
    await setDoc(docRef, stripUndefined(cleanData));
  } catch (error) {
    console.warn("⚠️ Lỗi lưu meeting (có thể do limit 1MB). Đang thử giảm dung lượng...", error);
    try {
      const docRef = doc(db, COLLECTION_NAME, meeting.id);
      const lightSegments = meeting.segments.map((s: Segment) => {
        const { words, ...rest } = s;
        return rest;
      });
      const lightMeeting = { ...meeting, segments: lightSegments };
      const cleanData = structuredClone(lightMeeting) as unknown as Record<string, unknown>;
      await setDoc(docRef, stripUndefined(cleanData));
    } catch (fallbackError) {
      console.error("Vẫn lỗi sau khi giảm dung lượng:", fallbackError);
      throw fallbackError;
    }
  }
};

export const PAGE_SIZE = 20;

export const getMeetingsPaginated = async (
  userId: string,
  _cursor?: QueryDocumentSnapshot,
  deleted?: boolean
): Promise<{ meetings: Meeting[]; lastDoc: QueryDocumentSnapshot | null; hasMore: boolean }> => {
  const constraints: QueryConstraint[] = [
    where("userId", "==", userId),
  ];
  if (deleted !== undefined) {
    constraints.push(where("isDeleted", "==", deleted));
  }
  constraints.push(limit(PAGE_SIZE + 1));

  const q = query(collection(db, COLLECTION_NAME), ...constraints);
  const snap = await getDocs(q);
  const docs = snap.docs;
  const hasMore = docs.length > PAGE_SIZE;
  const visible = hasMore ? docs.slice(0, PAGE_SIZE) : docs;

  const sorted = visible.map(d => d.data() as Meeting).sort((a, b) => b.createdAt - a.createdAt);

  return {
    meetings: sorted,
    lastDoc: visible[visible.length - 1] ?? null,
    hasMore
  };
};

export const getAllMeetings = async (userId: string): Promise<Meeting[]> => {
  try {
    const meetingsRef = collection(db, COLLECTION_NAME);
    const q = query(
      meetingsRef,
      where("userId", "==", userId)
    );
    const querySnapshot = await getDocs(q);
    return querySnapshot.docs
      .map(doc => doc.data() as Meeting)
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch (error) {
    console.error("Lỗi lấy danh sách:", error);
    return [];
  }
};

export const getMeetingById = async (id: string): Promise<Meeting | undefined> => {
  try {
    const docRef = doc(db, COLLECTION_NAME, id);
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      return await hydrateMeeting(docSnap.data() as Meeting);
    }
    return undefined;
  } catch (error) {
    // Firestore trả "Missing or insufficient permissions" khi doc không tồn tại
    // (vì rule không cho phép đọc doc không tồn tại). Đây là flow bình thường
    // (vd draft chỉ có ở IndexedDB), không phải lỗi thật → chỉ log debug.
    console.debug("getMeetingById: no doc or no permission:", error);
    return undefined;
  }
};

export type SharedMeeting = Meeting & {
  sharedAttendance?: import("../reports/participant-report").ParticipantSummary[];
  sharedPlayback?: import("../shared-playback").SharedPlayback;
};

export const getMeetingByShareId = async (shareId: string, initial = false): Promise<SharedMeeting | undefined> => {
  try {
    const response = await fetch(`/api/share/${encodeURIComponent(shareId)}${initial ? "?view=initial" : ""}`, initial ? undefined : { cache: "no-store" });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error("Không thể tải cuộc họp được chia sẻ");
    return await response.json() as SharedMeeting;
  } catch (error) {
    if (initial) throw error;
    console.error("Lỗi lấy từ share link:", error);
    return undefined;
  }
};

export const updateMeetingProcess = async (id: string, updates: Partial<Meeting>) => {
  const docRef = doc(db, COLLECTION_NAME, id);
  await updateDoc(docRef, stripUndefined(updates as unknown as Record<string, unknown>));
};

export async function finishTranscriptionJob(meeting: Meeting, jobId: string, updates: Partial<Meeting>) {
  if (meeting.contentPaged && updates.segments && updates.speakers) {
    const token = await meetingAuth.currentUser?.getIdToken();
    const response = await fetch(`/api/meetings/${encodeURIComponent(meeting.id)}/content`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ transcriptionJobId: jobId, segments: updates.segments, speakers: updates.speakers }),
    });
    if (response.status === 409) return false;
    if (!response.ok) throw new Error("Không thể lưu kết quả phiên âm.");
    return true;
  }

  const ref = doc(db, COLLECTION_NAME, meeting.id);
  return runTransaction(db, async transaction => {
    const current = (await transaction.get(ref)).data() as Meeting | undefined;
    if (current?.jobId !== jobId || current.status !== MEETING_STATUS.TRANSCRIBING || current.isDeleted) return false;
    const completed = updates.status === MEETING_STATUS.TRANSCRIBED;
    transaction.update(ref, {
      ...updates,
      ...(completed ? {
        errorMessage: deleteFieldValue(),
        summaryNeedsReview: !!current.summary,
      } : {}),
    });
    return true;
  });
}

export const toggleTrashMeeting = async (id: string, isDeleted: boolean) => {
  const docRef = doc(db, COLLECTION_NAME, id);
  await updateDoc(docRef, { isDeleted });
};

export const deleteMeetingPermanent = async (id: string) => {
  const docRef = doc(db, COLLECTION_NAME, id);
  await deleteDoc(docRef);
};

export const updateMeetingTitle = async (id: string, newTitle: string) => {
  const docRef = doc(db, COLLECTION_NAME, id);
  await updateDoc(docRef, { title: newTitle });
};

export const updateMeetingFolder = async (meetingId: string, folderId: string | null) => {
  const docRef = doc(db, COLLECTION_NAME, meetingId);
  await updateDoc(docRef, { folderId: folderId });
};

export const subscribeToActiveMeetings = (userId: string, onUpdate: (meetings: Meeting[]) => void) => {
  const q = query(
    collection(db, COLLECTION_NAME),
    where("userId", "==", userId),
    where("status", "==", MEETING_STATUS.TRANSCRIBING)
  );
  return onSnapshot(q, (snapshot) => {
    const meetings = snapshot.docs.map(doc => doc.data() as Meeting);
    onUpdate(meetings);
  }, (error) => {
    console.error("Lỗi listen active meetings:", error);
  });
};

export const getActiveTranscribingMeetings = async (userId: string): Promise<Meeting[]> => {
  const q = query(
    collection(db, COLLECTION_NAME),
    where("userId", "==", userId),
    where("status", "==", MEETING_STATUS.TRANSCRIBING)
  );
  const snap = await getDocs(q);
  return snap.docs.map(d => d.data() as Meeting);
};

export const seedInitialData = async (userId: string) => {
  if (!userId) return;
  const meetings = await getAllMeetings(userId);
  if (meetings.length === 0) {
    try {
      const parsedData = parseTranscriptFile(RAW_TRANSCRIPT_FILE);
      const seedMeeting: Meeting = {
        id: `demo-${userId}`,
        userId: userId,
        title: "Talkshow: Tương lai ngành xuất bản (Demo)",
        createdAt: Date.now(),
        duration: 480,
        audioUrl: "/demo.mp3",
        segments: parsedData.segments,
        speakers: parsedData.speakers,
        summary: RAW_SUMMARY_FILE,
        status: MEETING_STATUS.COMPLETED,
        isDeleted: false
      };
      await saveMeeting(seedMeeting);
      return true;
    } catch (e) {
      console.error("Lỗi tạo data mẫu:", e);
    }
    return false;
  }
};
