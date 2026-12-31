// app/lib/api.ts
import { ref, uploadBytesResumable, getDownloadURL } from "firebase/storage";
import { storage, auth } from "./firebase";
import { parseAiJson } from "./json-parser";
import { needsGeminiKey } from "./ai-errors";
import { isValidAiSessionId } from "./ai-session";
import { getLocalReportTimeZone } from "./reports/report-time";
async function transcriptionRequest(body?: Record<string, unknown>, jobId?: string) {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Vui lòng đăng nhập để phiên âm.");
  const response = await fetch(jobId ? `/api/transcription?id=${encodeURIComponent(jobId)}` : "/api/transcription", {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
    ...(jobId ? { signal: AbortSignal.timeout(20_000) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || (jobId && typeof data.status !== "string")) {
    throw Object.assign(new Error(data?.error || "Không thể gọi dịch vụ phiên âm."), {
      status: response.status,
      code: data?.code,
    });
  }
  return data;
}

interface SendTaskEmailResult {
  count: number;
  failures: number;
}

/**
 * Wrapper chung gọi /api/gemini với safety net:
 * - AbortController timeout (mặc định 7 phút)
 * - Đọc body an toàn qua response.text() + try/catch
 * - Check response.ok, throw error có status code
 * - Log request + response status
 */
export type AiMeetingScope = { kind: "meeting" | "live" | "extension"; id: string };

// Live insights retry on their own, so do not raise the same toast every few seconds.
let lastLiveNotice = 0;
function shouldNotify(mode: unknown) {
  if (mode !== "segment") return true;
  if (Date.now() - lastLiveNotice < 300_000) return false;
  lastLiveNotice = Date.now();
  return true;
}

export async function postGemini(body: Record<string, unknown> & { sessionId: string }, timeoutMs = 420_000, signal?: AbortSignal): Promise<any> {
  if (!isValidAiSessionId(body.sessionId)) throw new Error("Invalid or missing sessionId");
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  // The caller can cancel too (e.g. the user stops a summary).
  const stop = () => controller.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop, { once: true });

  try {
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error("Vui lòng đăng nhập để dùng AI.");
    const response = await fetch('/api/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
        // Lets the server finish and save the report even if this tab closes (worker/index.ts).
        ...(body.saveSummary ? { 'x-summary-run': '1' } : {}) },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const rawBody = await response.text();
    let data: any = {};
    try {
      data = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      data = { error: rawBody.slice(0, 200) };
    }

    console.log('[gemini]', body.mode, '→ status:', response.status);

    if (!response.ok) {
      const err = new Error(data.error || `HTTP ${response.status}`);
      (err as any).status = response.status;
      (err as any).code = data.code;
      if (data.settingsUrl && (data.code === "PREMIUM_MINUTES_REQUIRED" || needsGeminiKey(data)) && typeof window !== "undefined" && shouldNotify(body.mode)) {
        const { toast } = await import("sonner");
        const needsMinutes = data.code === "PREMIUM_MINUTES_REQUIRED";
        toast.error(data.error, { id: "ai-account", action: {
          label: needsMinutes ? "Xem số dư phút" : "Liên kết Gemini",
          // A new tab keeps a recording in this one running.
          onClick: () => { window.open(needsMinutes ? "/settings#minutes" : "/settings#gemini", "_blank", "noopener"); },
        } });
      }
      throw err;
    }

    return data;
  } catch (e: any) {
    if (e?.name === "AbortError") {
      console.error('[gemini] timeout after', timeoutMs, 'ms, mode:', body.mode);
    }
    throw e;
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", stop);
  }
}

// Gửi email phân công nhiệm vụ (bắt buộc kèm Firebase ID token)
export const sendTaskEmails = async (
  tasks: { task: string; deadline: string; email: string[] }[],
  meetingTitle: string
): Promise<SendTaskEmailResult> => {
  const token = await auth.currentUser?.getIdToken().catch(() => null);
  if (!token) {
    throw new Error("AUTH_REQUIRED");
  }

  const response = await fetch("/api/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ tasks, meetingTitle }),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      data?.error === "Unauthorized" || data?.error === "Invalid token"
        ? "AUTH_EXPIRED"
        : data?.error === "Too many requests"
        ? "RATE_LIMITED"
        : data?.error === "Server misconfigured"
        ? "SERVER_CONFIG"
        : "SERVER_ERROR";
    const error = new Error(message) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }

  return { count: data?.count ?? 0, failures: data?.failures ?? 0 };
};

// --- HÀM 1: GỠ BĂNG (Audio -> Text) - Dùng RunPod Async --
// 1. Upload file lên Firebase (Thay thế Vercel Blob)
export const uploadAudioToFirebase = (
  file: File, 
  userId: string,
  onProgress?: (progress: number) => void
): Promise<string> => {
  return new Promise((resolve, reject) => {
    const fileName = `${Date.now()}-${file.name.replace(/\s+/g, '_')}`;
    const storageRef = ref(storage, `users/${userId}/uploads/${fileName}`);

    const uploadTask = uploadBytesResumable(storageRef, file);

    uploadTask.on(
      "state_changed",
      (snapshot) => {
        const progress = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100);
        if (onProgress) onProgress(progress);
      },
      (error) => {
        console.error("Firebase Upload Error:", error);
        reject(error);
      },
      async () => {
        const downloadURL = await getDownloadURL(uploadTask.snapshot.ref);
        resolve(downloadURL);
      }
    );
  });
};

// 2. Gọi RunPod (Chỉ gửi URL, server ko cần sửa gì cả)
export const startTranscriptionJob = async (
  audioUrl: string,
  language: "vi" | "en" = "vi",
  options: { enhanceAudio?: boolean } = {},
): Promise<string> => {
  const data = await transcriptionRequest({ audioUrl, language, ...options });
  return data.id;
};


// --- HÀM 2: TÓM TẮT NHANH (Text -> Summary) ---
// [SỬA] Dùng Gemini (Next.js API) để trả kết quả NGAY LẬP TỨC
export const NO_INSIGHT = "Không có nội dung chính.";

export const requestSegmentSummary = async (text: string, sessionId: string, previousSummary: string = "", aiMeeting?: AiMeetingScope, previousText: string = ""): Promise<string> => {
  const data = await postGemini({ text, previousSummary, previousText, sessionId, aiMeeting, mode: "segment" });
  // "-" means the segment held nothing new.
  if (typeof data.summary === "string" && data.summary.trim() === "-") return "";
  if (typeof data.summary === "string" && data.summary.trim()) return data.summary;
  throw new Error("AI chưa trả nội dung tóm tắt. Vui lòng thử lại.");
};

// Gọi Gemini trả về Text luôn
export const requestSummary = async (
  text: string,
  sessionId: string,
  templateStructure?: string,
  objectives?: string,
  createdAt?: number,
  duration?: number,
  summaryOperationId?: string,
  signal?: AbortSignal,
  /** Lets the server store the report itself, so the result does not depend on this tab. */
  saveSummary?: { wordSource?: import("./docx/wordTemplate").WordSource; recordingSaved?: boolean },
): Promise<{ summary: string; saved: boolean }> => {
  try {
    const data = await postGemini({
      text: text,
      mode: "full", // Báo hiệu tóm tắt full
      sessionId,
      templateStructure: templateStructure,
      meetingObjectives: objectives,
      createdAt: createdAt,
      duration: duration,
      timeZone: getLocalReportTimeZone(),
      summaryOperationId,
      saveSummary,
    }, undefined, signal);

    if (data.summary) {
      return { summary: data.summary, saved: data.saved === true };
    }

    throw new Error("Model trả về nội dung rỗng");

  } catch (e) {
    console.error("Lỗi Full Summary:", e);
    throw e;
  }
};

export interface FillContext {
  summary?: string;
  speakers?: string[];
  objectives?: string;
  aiMeeting?: AiMeetingScope;
}

export const requestFillPlaceholders = async (
  placeholders: string[],
  sessionId: string,
  context?: FillContext
): Promise<Record<string, string>> => {
  const data = await postGemini({
    mode: "fill_placeholders",
    sessionId,
    placeholders,
    context: context || {},
    aiMeeting: context?.aiMeeting,
  });

  if (!data.summary) {
    throw new Error("AI không trả về kết quả.");
  }
  const parsed = parseAiJson(data.summary, "fill_placeholders", "object");
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed as Record<string, string>;
  }
  return {};
};

export interface DetectFillItem {
  marker: string;
  value: string;
}

export const requestDetectFill = async (
  text: string,
  sessionId: string,
  context?: FillContext
): Promise<DetectFillItem[]> => {
  const data = await postGemini({
    mode: "detect_fill",
    sessionId,
    text,
    context: context || {},
    aiMeeting: context?.aiMeeting,
  });

  if (!data.summary) {
    throw new Error("AI không trả về kết quả.");
  }
  const parsed = parseAiJson(data.summary, "detect_fill", "array");
  if (Array.isArray(parsed)) {
    return parsed.filter((i): i is DetectFillItem =>
      !!i && typeof (i as { marker?: unknown }).marker === "string" &&
      (i as { marker: string }).marker.trim() !== ""
    );
  }
  return [];
};

export interface RunPodJobStatus {
  id?: string;
  status: string;
  output?: {
    transcript?: string | Record<string, unknown>[];
    segments?: Record<string, unknown>[];
    [key: string]: unknown;
  };
  error?: string;
  [key: string]: unknown;
}

// --- HÀM 4: CHECK TRẠNG THÁI JOB ---
export const checkJobStatusOnce = (jobId: string): Promise<RunPodJobStatus> =>
  transcriptionRequest(undefined, jobId);

// --- HÀM 5: HYBRID TRANSCRIPTION (RunPod Serverless) ---
export const startHybridTranscriptionJob = async (audioUrl: string, diarization: Record<string, unknown>[], language: "vi" | "en" = "vi"): Promise<string> => {
  const data = await transcriptionRequest({ audioUrl, diarization, language });
  return data.id;
};
