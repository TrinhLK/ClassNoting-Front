"use client";
import { speakersFromSegments } from "../lib/realtime-protocol";

import React, { useCallback, useMemo, useState, useEffect, useRef } from "react";
import { Sparkles, AlignLeft, AlertCircle, Users } from "lucide-react";
import { NO_INSIGHT, requestSegmentSummary, uploadAudioToFirebase, postGemini } from "../lib/api";
import { saveMeeting, updateLiveSession, endLiveSession } from "../lib/db";
import { useAuth } from "../context/AuthContext";
import useLocalTranscription from "../hooks/useLocalTranscription";
import { useGlobalUI } from "../context/GlobalUIProvider";
import LiveControls from "./Live/Controls";
import LiveHeader from "./Live/Header";
import LiveStatusBar from "./Live/StatusBar";
import TranscriptView from "./Live/TranscriptView";
import LVSummaryPanel from "./Live/LVSummaryPanel";
import MeetActivityPanel from "./Live/MeetActivityPanel";
import { MEETING_STATUS } from "../lib/constants";
import { createAiSessionId } from "../lib/ai-session";
import { useRecordingAllowance } from "../hooks/useRecordingAllowance";
import { LOW_BALANCE_MS, PREMIUM_REQUIRED } from "../lib/minute-plan";
import { liveInsightError, liveRetryDelay, needsGeminiKey } from "../lib/ai-errors";
import { saveExtensionRecording } from "../lib/extension-recording-client";
import { useExtensionRecorder } from "../hooks/useExtensionRecorder";

type SummaryItem = {
  id: number;
  content: string;
  isLoading: boolean;
  failed?: boolean;
  linkGemini?: boolean;
  timestamp?: number;
};

interface MobileTabBtnProps {
  active: boolean;
  onClick: () => void;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
}

const MobileTabBtn = ({ active, onClick, icon: Icon, label }: MobileTabBtnProps) => (
  <button
    onClick={onClick}
    className={`flex-1 py-2 text-sm font-medium flex items-center justify-center gap-2 rounded-lg transition-all ${active ? "bg-white text-indigo-600 shadow-sm border border-slate-200" : "text-slate-500 hover:bg-slate-100"
      }`}
  >
    <Icon className="w-4 h-4" /> {label}
  </button>
);

export default function LiveRecordingState({
  onFinish, onBack, initialLanguage = "vi", initialTitle, initialObjectives, extensionSessionId, recorderExtensionId, recorderLaunch, initialCaptureSystemAudio = false
}: {
  onFinish: (meetingId?: string) => void,
  onBack: () => void,
  initialLanguage?: "vi" | "en",
  initialTitle?: string,
  initialObjectives?: string,
  extensionSessionId?: string,
  recorderExtensionId?: string,
  recorderLaunch?: string,
  initialCaptureSystemAudio?: boolean
}) {
  const { user } = useAuth();
  const [summaries, setSummaries] = useState<SummaryItem[]>([]);
  const [timer, setTimer] = useState(0);
  const [volume, setVolume] = useState(0);
  const [isRecording, setIsRecording] = useState(false);
  const [needsPlayback, setNeedsPlayback] = useState(false);
  const [mobileTab, setMobileTab] = useState<"transcript" | "meet" | "summary">("transcript");
  const [isUploading, setIsUploading] = useState(false);
  const [language, setLanguage] = useState<"vi" | "en">(initialLanguage);
  const [remainingMinutesWarning, setRemainingMinutesWarning] = useState<number | null>(null);
  const [meetingTitle, setMeetingTitle] = useState(initialTitle || `Cuộc họp trực tiếp ${new Date().toLocaleDateString('vi-VN')}`);
  const [objectives, setObjectives] = useState(initialObjectives || "");

  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  const liveSessionIdRef = useRef<string | null>(null);
  const [isCopied, setIsCopied] = useState(false);

  const recordingStartedAtRef = useRef(Date.now());

  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  const requestWakeLock = useCallback(async () => {
    try {
      if ('wakeLock' in navigator) {
        wakeLockRef.current = await navigator.wakeLock.request('screen');
      }
    } catch (err) {
      console.warn(`Wake Lock error: ${err}`);
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    if (wakeLockRef.current) {
      wakeLockRef.current.release().then(() => {
        wakeLockRef.current = null;
      });
    }
  }, []);

  const { toast, confirm } = useGlobalUI();
  const saveInFlight = useRef(false);
  const startInFlight = useRef(false);
  // "mic": waiting for the browser's audio. "confirm": audio is running, or paused, while the server confirms the minutes.
  const [startPhase, setStartPhase] = useState<"mic" | "confirm" | null>(null);
  const confirmingRef = useRef<Promise<void> | null>(null);
  const captureStartedAt = useRef(0);
  const recordingSaved = useRef(false);
  const captureCancelled = useRef(false);
  const autoSaveOnLimit = useRef<() => void>(() => {});
  const { allowance, isReconnecting: isAllowanceReconnecting, start: authorizeRecording, stop: releaseRecording } = useRecordingAllowance(
    () => autoSaveOnLimit.current(),
    () => toast.warning("Bạn chỉ còn khoảng 60 phút ghi âm. EzNoting sẽ dừng và lưu khi hết phút."),
  );
  const visibleMobileTab = (mobileTab === "summary" && !allowance?.canUsePremium)
    || (mobileTab === "meet" && !extensionSessionId) ? "transcript" : mobileTab;
  const premiumRef = useRef(false);
  premiumRef.current = allowance?.canUsePremium === true;
  const isSizeWarningShownRef = useRef(false);


  const [captureSystemAudio, setCaptureSystemAudio] = useState(initialCaptureSystemAudio);

  useEffect(() => {
    const saved = localStorage.getItem("captureSystemAudio");
    if (initialCaptureSystemAudio || saved === "true") setCaptureSystemAudio(true);
  }, [initialCaptureSystemAudio]);

  const toggleCaptureSystemAudio = useCallback(() => {
    setCaptureSystemAudio(prev => {
      const newValue = !prev;
      localStorage.setItem("captureSystemAudio", String(newValue));
      return newValue;
    });
  }, []);

  const summariesEndRef = useRef<HTMLDivElement>(null);
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const animationRef = useRef<number>(0);

  // Refs for Audio Mixing
  const audioContextRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const sysStreamRef = useRef<MediaStream | null>(null);

  // --- LOGIC TÓM TẮT THÔNG MINH ---
  const bufferTextRef = useRef("");
  // Independent of the public live-share ID; retained across pause/resume.
  const aiSessionIdRef = useRef<string | null>(null);
  const silenceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const wordCountRef = useRef(0);

  const isInterimActiveRef = useRef(false);
  const flushDeferredCountRef = useRef(0);

  // Transcript whose live insight failed. It is sent again with the next one or on a timer.
  const failedInsightRef = useRef<{ text: string; timestamp: number } | null>(null);
  const insightFailuresRef = useRef(0);
  // Speech just before the next segment, so the model can follow a sentence cut in two.
  const lastSegmentRef = useRef("");
  const insightRetryRef = useRef<NodeJS.Timeout | null>(null);
  const resetInsightRetry = useCallback(() => {
    if (insightRetryRef.current) clearTimeout(insightRetryRef.current);
    insightRetryRef.current = null;
    failedInsightRef.current = null;
    lastSegmentRef.current = "";
    insightFailuresRef.current = 0;
  }, []);
  // Dropping the session ID also stops a request still in flight from scheduling a retry.
  useEffect(() => () => { aiSessionIdRef.current = null; resetInsightRetry(); }, [resetInsightRetry]);

  const summarizeSegment = useCallback(async (content: string, currentTimer: number) => {
    const failed = failedInsightRef.current;
    failedInsightRef.current = null;
    if (insightRetryRef.current) clearTimeout(insightRetryRef.current);
    insightRetryRef.current = null;
    const textToProcess = [failed?.text, content].filter(Boolean).join("\n");
    if (!textToProcess) return;
    const timestamp = failed?.timestamp ?? currentTimer;

    // UI Loading. A retried segment replaces its failed row.
    const currentId = Date.now();
    const previewText = textToProcess.length > 50 ? textToProcess.substring(0, 50) + "..." : textToProcess;
    setSummaries(prev => [...prev.filter(item => !item.failed), {
      id: currentId,
      content: `⏳ Đang xử lý: "${previewText}"`,
      isLoading: true,
      timestamp
    }]);

    const sessionId = aiSessionIdRef.current ??= createAiSessionId("live");
    try {
      const prevSummary = latestStateRef.current.summaries
        .filter(s => !s.isLoading && !s.failed && s.content !== NO_INSIGHT)
        .slice(-2)
        .map(s => s.content)
        .join("\n");
      const summary = await requestSegmentSummary(textToProcess, sessionId, prevSummary, { kind: "live", id: liveSessionIdRef.current || "" }, lastSegmentRef.current);
      if (aiSessionIdRef.current !== sessionId) return;
      lastSegmentRef.current = textToProcess;
      insightFailuresRef.current = 0;
      setSummaries(prev => prev.map(item =>
        item.id === currentId
          ? { ...item, content: summary || NO_INSIGHT, isLoading: false }
          : item
      ));
    } catch (e) {
      if (aiSessionIdRef.current !== sessionId) return;
      // Another segment may have failed while this one was running: keep both, oldest first.
      const other = failedInsightRef.current as { text: string; timestamp: number } | null;
      const parts = [{ text: textToProcess, timestamp }, ...(other ? [other] : [])].sort((x, y) => x.timestamp - y.timestamp);
      failedInsightRef.current = { text: parts.map(part => part.text).join("\n"), timestamp: parts[0].timestamp };
      insightFailuresRef.current += 1;
      setSummaries(prev => prev.filter(item => !item.failed).map(item =>
        item.id === currentId
          ? { ...item, content: liveInsightError(e), timestamp: parts[0].timestamp, isLoading: false, failed: true, linkGemini: needsGeminiKey(e) }
          : item
      ));
      if (insightRetryRef.current) clearTimeout(insightRetryRef.current);
      insightRetryRef.current = setTimeout(() => {
        if (!saveInFlight.current && !recordingSaved.current) void retryInsightRef.current();
      }, liveRetryDelay(insightFailuresRef.current));
    }
  }, []);
  const retryInsightRef = useRef(async () => {});
  retryInsightRef.current = () => summarizeSegment("", latestStateRef.current.timer);

  // 1. Hàm gọi API tóm tắt
  const flushBuffer = useCallback(async (force: boolean = false) => {
    if (!premiumRef.current) return;
    const content = bufferTextRef.current.trim();
    const minWords = force ? 2 : 10; // Giảm ngưỡng tối thiểu xuống 10 từ cho nhạy

    if (wordCountRef.current < minWords) return;

    if (!force && isInterimActiveRef.current) {
      flushDeferredCountRef.current += 1;
      // Force flush nếu đã defer quá 5 lần (10s)
      if (flushDeferredCountRef.current > 5) {
        flushDeferredCountRef.current = 0;
      } else {
        if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
        silenceTimerRef.current = setTimeout(() => flushBuffer(false), 2000);
        return;
      }
    }

    flushDeferredCountRef.current = 0;

    const currentTimer = latestStateRef.current.timer;
    bufferTextRef.current = "";
    wordCountRef.current = 0;
    await summarizeSegment(content, currentTimer);
  }, [summarizeSegment]);

  const handleDeepgramFinal = useCallback(({ speaker, content }: { speaker: number; content: string }) => {
    if (!premiumRef.current && !confirmingRef.current) return;
    const formattedLine = `Speaker ${speaker}: ${content}`;
    bufferTextRef.current += (bufferTextRef.current ? "\n" : "") + formattedLine;

    const newWords = content.trim().split(/\s+/).length;
    wordCountRef.current += newWords;
    // Minutes not confirmed yet: keep the words for the next segment.
    if (!premiumRef.current) return;

    if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);

    // RULE 3: Tràn ly (>80 từ) -> Ép tóm tắt ngay
    if (wordCountRef.current > 80) {
      flushBuffer(true);
      return;
    }

    // [TINH CHỈNH TIMEOUT] 
    // - Đủ 30 từ -> Chờ 2s (Siêu nhanh)
    // - Ít từ -> Chờ 3s (Nhanh hơn nhiều so với 10s cũ)
    // Lý do: Nếu người ta đã ngắt lời 3s nghĩa là hết ý rồi, tóm tắt luôn đi.
    const isLongText = wordCountRef.current >= 30;
    const timeoutMs = isLongText ? 2000 : 3000;

    silenceTimerRef.current = setTimeout(() => {
      // Hết giờ chờ -> Gọi hàm flush
      // Lưu ý: Trong flushBuffer đã có logic check isInterimActiveRef để hoãn nếu cần
      flushBuffer();
    }, timeoutMs);
  }, [flushBuffer]);

  const meetRecording = Boolean(extensionSessionId);
  const localASR = useLocalTranscription(handleDeepgramFinal, undefined, { meetRecording });
  const remoteFinal = useCallback(({ speaker, content }: { speaker: number; content: string }) =>
    handleDeepgramFinal({ speaker: speaker < 0 ? -1 : speaker + 10000, content }), [handleDeepgramFinal]);
  const remoteASR = useLocalTranscription(remoteFinal, undefined, { meetRecording });
  const segments = useMemo(() => [...localASR.segments,
    ...remoteASR.segments.map(s => ({ ...s, speaker: s.speaker < 0 ? -1 : s.speaker + 10000 }))
  ].sort((a, b) => (a.words?.[0]?.start || 0) - (b.words?.[0]?.start || 0)), [localASR.segments, remoteASR.segments]);
  const interims = useMemo(() => [localASR.interimContent, remoteASR.interimContent].filter(Boolean),
    [localASR.interimContent, remoteASR.interimContent]);
  const interimContent = interims.join(" · ");
  const connectionError = localASR.connectionError || remoteASR.connectionError;
  const canRetryASR = Boolean(
    (localASR.connectionError && !localASR.isListening) || (remoteASR.connectionError && !remoteASR.isListening)
  );
  const startListening = async (stream: MediaStream, offset: number, lang: string) => {
    const systemStream = sysStreamRef.current;
    if (micStreamRef.current || !systemStream) {
      await localASR.startListening(micStreamRef.current || stream, offset, lang);
    }
    if (systemStream) {
      const audio = systemStream === stream ? stream : new MediaStream(systemStream.getAudioTracks());
      await remoteASR.startListening(audio, offset, lang);
    }
  };
  const stopListening = async () => { await Promise.all([localASR.stopListening(), remoteASR.stopListening()]); };
  const resetTranscript = () => { localASR.resetTranscript(); remoteASR.resetTranscript(); };


  useEffect(() => {
    const hasInterim = interimContent && interimContent.trim().length > 0;
    isInterimActiveRef.current = !!hasInterim;
  }, [interimContent]);

  useEffect(() => {
    const handleVisibilityChange = async () => {
      if (document.visibilityState === 'visible' && isRecording) {
        await requestWakeLock();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [isRecording]);

  // --- AUTO-SAVE LOGIC (ZIPFORMER BRANCH) ---
  const draftIdRef = useRef<string>(crypto.randomUUID());
  const lastSavedChunkIndexRef = useRef(0);
  const draftWriteRef = useRef<Promise<void> | null>(null);
  const uploadedAudioUrlRef = useRef<string | null>(null);

  // UseRef để access state mới nhất trong setInterval (tránh closure stale)
  const latestStateRef = useRef({ segments, summaries, timer, isRecording: false });
  useEffect(() => {
    latestStateRef.current = { segments, summaries, timer, isRecording };
  }, [segments, summaries, timer, isRecording]);

  // Setup Auto-save Loop
  useEffect(() => {
    const draftInterval = 5000;
    let lastDraftAt = Date.now();
    let lastLive: { sessionId: string; segments: typeof segments; summary: string } | undefined;
    const persist = async () => {
      try {
        // A. Save Metadata
        const { segments, summaries, timer } = latestStateRef.current;
        const now = Date.now();
        const saveDraft = !meetRecording || now - lastDraftAt >= draftInterval;
        const sessionId = liveSessionIdRef.current;
        const finalSummary = summaries
          .filter(s => !s.isLoading && !s.failed)
          .map(s => `[${formatTime(s.timestamp || 0)}] ${s.content}`)
          .join("\n\n");
        const syncLive = sessionId !== null && (!meetRecording || lastLive?.sessionId !== sessionId
          || lastLive.segments !== segments || lastLive.summary !== finalSummary);
        if (!saveDraft && !syncLive) return;

        // Map segments sang format chuẩn DB
        let finalSegments = segments.map((s, idx) => ({
          id: `seg_${idx}`,
          start: s.words?.[0]?.start || 0,
          end: s.words?.[s.words.length - 1]?.end || 0,
          text: s.content,
          speakerId: `SPEAKER_${String(s.speaker).padStart(2, '0')}`,
          uncertain: s.speaker < 0 || s.uncertain === true,
          words: s.words || []
        }));

        const payloadSize = new Blob([JSON.stringify({ segments: finalSegments, summary: finalSummary })]).size;

        let sizeForCalculation = payloadSize;
        let bytesPerMinute = 15000; // Tốc độ tiêu thụ mặc định (có mảng words)
        let isLightMode = false;

        // Nếu dung lượng thật chạm ngưỡng 850KB, tự động bỏ mảng words (light mode)
        // - Vừa dùng để tính sizeForCalculation/remainingMinutes chuẩn
        // - VỪA dùng để save thực tế (tránh Firestore vượt 1MB)
        if (payloadSize > 850000) {
          isLightMode = true;
          const stripped = finalSegments.map(s => {
            const { words: _words, ...rest } = s;
            return rest;
          });
          finalSegments = stripped as typeof finalSegments;
          sizeForCalculation = new Blob([JSON.stringify({ segments: finalSegments, summary: finalSummary })]).size;
          bytesPerMinute = 3000; // Tốc độ tiêu thụ bộ nhớ siêu thấp khi chỉ chỉ lưu Text
        }

        const remainingBytes = 1048576 - sizeForCalculation; // Giới hạn 1MB
        const remainingMinutes = Math.max(0, Math.floor(remainingBytes / bytesPerMinute));

        setRemainingMinutesWarning(remainingMinutes > 999 ? 999 : remainingMinutes);

        if (isLightMode && !isSizeWarningShownRef.current) {
          isSizeWarningShownRef.current = true;
          toast.warning(`Dung lượng lớn: Hệ thống đã tự động tắt hiệu ứng đổi màu chữ chạy theo giọng nói để tiết kiệm bộ nhớ. Bạn có thể yên tâm thu âm thêm khoảng ${remainingMinutes} phút nữa!`);
        }

        if (saveDraft) {
          const { saveDraftMeta, appendAudioChunks } = await import("../lib/indexedDB");

          await saveDraftMeta({
            id: draftIdRef.current,
            userId: user?.uid,
            title: meetingTitle.trim() || `Bản nháp ${new Date().toLocaleString('vi-VN')}`,
            createdAt: recordingStartedAtRef.current,
            duration: timer,
            segments: finalSegments,
            summary: finalSummary,
            speakers: speakersFromSegments(finalSegments),
            isDeleted: false,
            source: extensionSessionId ? "extension" : "live",
            ...(extensionSessionId ? { extensionSessionId } : {}),
            objectives: objectives.trim() || undefined
          });

          const newChunks = audioChunksRef.current.slice(lastSavedChunkIndexRef.current);
          if (newChunks.length > 0) {
            await appendAudioChunks(draftIdRef.current, newChunks);
            lastSavedChunkIndexRef.current += newChunks.length;
          }
          lastDraftAt = now;
        }

        if (syncLive && liveSessionIdRef.current === sessionId) {
          await updateLiveSession(sessionId, finalSegments, finalSummary);
          lastLive = { sessionId, segments, summary: finalSummary };
        }

      } catch (e) {
        console.error("Auto-save failed:", e);
      }
    };
    const interval = setInterval(() => {
      if (saveInFlight.current || recordingSaved.current || draftWriteRef.current || confirmingRef.current) return;
      if (!latestStateRef.current.isRecording && latestStateRef.current.timer === 0) return;
      draftWriteRef.current = persist().finally(() => { draftWriteRef.current = null; });
    }, meetRecording ? 1000 : draftInterval);

    return () => clearInterval(interval);
  }, [user, meetRecording, extensionSessionId, language]);

  // -----------------------------------------------------------
  // 👇👇👇 CHÈN CODE CẢNH BÁO TẮT TAB TẠI ĐÂY 👇👇👇
  // -----------------------------------------------------------
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const current = latestStateRef.current;
      if (current.isRecording || current.timer > 0 || current.segments.length > 0) {
        e.preventDefault();
        e.returnValue = ''; // Dòng này bắt buộc để hiện popup trên Chrome/Edge
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);

    // Cleanup function: Gỡ sự kiện khi component bị hủy (để tránh lỗi memory leak)
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);
  // -----------------------------------------------------------

  // --- UI Stuff (Giữ nguyên) ---
  useEffect(() => { if (mobileTab === 'summary') summariesEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [summaries, mobileTab]);
  useEffect(() => { if (mobileTab === 'transcript') transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [segments, interimContent, mobileTab]);
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null;
    if (isRecording) interval = setInterval(() => setTimer(t => t + 1), 1000);
    return () => { if (interval !== null) clearInterval(interval); };
  }, [isRecording]);
  const setupVisualizer = useCallback((stream: MediaStream) => {
    let audioCtx = audioContextRef.current;
    if (!audioCtx || audioCtx.state === 'closed') {
      const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx = new AudioContextClass();
      audioContextRef.current = audioCtx;
    } else if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }

    const ctx = audioCtx!;
    const analyzer = ctx.createAnalyser();
    const source = ctx.createMediaStreamSource(stream);
    source.connect(analyzer);
    analyzer.fftSize = 32;
    const dataArray = new Uint8Array(analyzer.frequencyBinCount);

    // Cancel old animation
    if (animationRef.current) cancelAnimationFrame(animationRef.current);

    const updateVolume = () => {
      analyzer.getByteFrequencyData(dataArray);
      let sum = 0; for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
      setVolume(sum / dataArray.length);
      animationRef.current = requestAnimationFrame(updateVolume);
    };
    updateVolume();
  }, []);

  const releaseCapture = useCallback(() => {
    releaseWakeLock();

    if (mediaRecorderRef.current?.state !== "inactive") mediaRecorderRef.current?.stop();
    mediaRecorderRef.current = null;

    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;

    if (audioContextRef.current) {
      audioContextRef.current.close().catch(e => console.error(e));
      audioContextRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach(track => track.stop());
      micStreamRef.current = null;
    }
    if (sysStreamRef.current) {
      sysStreamRef.current.getTracks().forEach(track => track.stop());
      sysStreamRef.current = null;
    }
  }, [releaseWakeLock]);

  const handeFullStop = useCallback(() => {
    releaseCapture();
    if (liveSessionIdRef.current) void endLiveSession(liveSessionIdRef.current);
  }, [releaseCapture]);

  // Runs while audio is already being captured, so the user does not wait for the server.
  const confirmRecording = useCallback((permission: Parameters<typeof authorizeRecording>[0], undo: () => void) => {
    setStartPhase("confirm");
    const confirming = (async () => {
      try {
        await authorizeRecording(permission);
        if (captureCancelled.current || liveSessionIdRef.current) return;
        liveSessionIdRef.current = permission.sessionId;
        setLiveSessionId(permission.sessionId);
      } catch (error) {
        if (animationRef.current) cancelAnimationFrame(animationRef.current);
        setVolume(0);
        undo();
        throw error;
      } finally {
        confirmingRef.current = null;
      }
    })();
    confirmingRef.current = confirming;
    return confirming;
  }, [authorizeRecording]);

  const startRecordingSession = useCallback(async (extensionStreamId?: string) => {
    if (!user || startInFlight.current || saveInFlight.current) return;
    startInFlight.current = true;
    captureCancelled.current = false;
    setStartPhase("mic");
    try {
      const sessionId = liveSessionIdRef.current ?? (extensionSessionId ? `ext_${extensionSessionId}` : `live-${crypto.randomUUID()}`);
      const permission = { sessionId, extensionSessionId, title: meetingTitle.trim(), language };
      // [CASE 1] NẾU ĐANG PAUSE -> RESUME LẠI
      const existingRecorder = mediaRecorderRef.current;
      const existingStream = streamRef.current;
      const isPaused = !!(existingStream && existingRecorder && existingRecorder.state === "paused");
      const wasHybrid = !!sysStreamRef.current;
      const modeChanged = isPaused && wasHybrid !== captureSystemAudio;

      if (isPaused && !modeChanged && existingRecorder && existingStream) {
        // Same mode, resume paused recorder với stream cũ
        const tracks = existingStream.getTracks();
        if (tracks.some(t => t.readyState === 'ended')) {
          console.warn("Tracks ended unexpectedly, restarting stream...");
          releaseCapture();
          // Fall through to Case 2
        } else {
          existingRecorder.resume();
          captureStartedAt.current = performance.now();
          setIsRecording(true);
          startListening(existingStream, timer, language);
          setupVisualizer(existingStream);
          await confirmRecording(permission, () => {
            if (existingRecorder.state === "recording") existingRecorder.pause();
            void stopListening();
          });
          return;
        }
      } else if (modeChanged) {
        // User đã toggle captureSystemAudio trong lúc pause → cần cấp lại stream với mode mới
        console.log(`Mode changed during pause (was ${wasHybrid ? 'hybrid' : 'mic-only'}, now ${captureSystemAudio ? 'hybrid' : 'mic-only'}). Re-acquiring stream.`);
        releaseCapture();
        // Fall through to Case 2
      }

      let finalStream: MediaStream;

      if (extensionStreamId) {
        const constraints = {
          mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: extensionStreamId },
        };
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: constraints as MediaTrackConstraints,
          video: false,
        });
        sysStreamRef.current = stream;
        if (!stream.getAudioTracks().length) throw new Error("Tab Meet không có luồng âm thanh.");
        // Chrome redirects audio from the captured tab. Play it through the recorder.
        const playback = new AudioContext();
        audioContextRef.current = playback;
        playback.createMediaStreamSource(stream).connect(playback.destination);
        setNeedsPlayback(playback.state === "suspended");
        void playback.resume().then(() => setNeedsPlayback(false), () => {});
        finalStream = stream;
      } else if (!captureSystemAudio) {
        // --- NORMAL MODE (Mic Only) ---
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        micStreamRef.current = stream;
        finalStream = stream;
      } else {
        // --- HYBRID MODE (Mic + System) ---
        // 1. Get System Audio (Tab/Screen)
        const sysStream = await navigator.mediaDevices.getDisplayMedia({
          video: true, // Required to get audio prompt
          audio: true // Start with system audio request
        });

        // Check if user actually shared audio
        const sysAudioTrack = sysStream.getAudioTracks()[0];
        if (!sysAudioTrack) {
          toast.warning("Bạn chưa tích vào 'Chia sẻ âm thanh' (Share system audio). Chỉ có hình ảnh được chia sẻ.");
          sysStream.getTracks().forEach(t => t.stop());
          return;
        }
        sysStreamRef.current = sysStream;

        // 2. Get Mic Audio
        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        micStreamRef.current = micStream;

        // 3. Mix them together
        const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const audioCtx = new AudioContextClass();
        audioContextRef.current = audioCtx;

        const micSource = audioCtx.createMediaStreamSource(micStream);
        const sysSource = audioCtx.createMediaStreamSource(sysStream);
        const dest = audioCtx.createMediaStreamDestination();

        micSource.connect(dest);
        sysSource.connect(dest);

        finalStream = dest.stream;
      }

      // Explicitly cleanup old streamRef if exists (should have been cleared, but just in case)
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
      }
      streamRef.current = finalStream;

      let mimeType = 'audio/webm;codecs=opus';
      if (!MediaRecorder.isTypeSupported(mimeType)) {
        mimeType = 'audio/webm';
      }
      if (!MediaRecorder.isTypeSupported(mimeType)) {
        mimeType = 'audio/mp4';
      }

      if (captureCancelled.current) {
        releaseCapture();
        return;
      }
      const mediaRecorder = new MediaRecorder(finalStream, { mimeType });
      const isNewSession = !liveSessionIdRef.current;
      const previousChunks = audioChunksRef.current.length;
      if (isNewSession) recordingStartedAtRef.current = Date.now();
      // Đảm bảo không xóa audioChunksRef.current ở đây (bạn đã làm ở bước trước)

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      mediaRecorder.onstop = () => {
        if (mediaRecorderRef.current === mediaRecorder) setIsRecording(false);
      };
      // Start with 1s timeslices for chunking
      mediaRecorder.start(1000);
      mediaRecorderRef.current = mediaRecorder;
      captureStartedAt.current = performance.now();
      setIsRecording(true);

      setupVisualizer(finalStream); // Gọi hàm visualizer đã tách
      startListening(finalStream, timer, language);
      requestWakeLock();
      await confirmRecording(permission, () => {
        // Not allowed to record: drop the audio captured while waiting for the answer.
        mediaRecorder.ondataavailable = null;
        audioChunksRef.current.length = previousChunks;
        releaseCapture();
        setTimer(timer);
        void stopListening().then(() => {
          if (!isNewSession) return;
          bufferTextRef.current = "";
          wordCountRef.current = 0;
          resetTranscript();
        });
      });
      if (captureCancelled.current) return;
      return true;
    } catch (err) {
      setIsRecording(false);
      if (mediaRecorderRef.current?.state !== "paused") releaseCapture();
      void releaseRecording();
      toast.error(err instanceof Error ? err.message : "Không thể bắt đầu ghi âm.");
    } finally {
      startInFlight.current = false;
      setStartPhase(null);
    }
  }, [captureSystemAudio, extensionSessionId, language, timer, user, meetingTitle, startListening, setupVisualizer, requestWakeLock, confirmRecording, releaseRecording, releaseCapture, stopListening, resetTranscript, toast]);

  const stopRecordingSession = useCallback(async () => {
    setIsRecording(false);
    const draining = stopListening();
    const releasing = releaseRecording();
    releaseWakeLock();

    if (mediaRecorderRef.current?.state === "recording") {
      mediaRecorderRef.current.pause();
    }

    if (animationRef.current) cancelAnimationFrame(animationRef.current);
    setVolume(0);
    await Promise.all([draining, releasing]);
  }, [stopListening, releaseWakeLock, releaseRecording]);

  // --- ACTIONS ---
  const scrollToLiveSegment = useCallback((time: number) => {
    // Tìm segment có start gần nhất với time
    const targetSegment = segments.find(s => {
      const start = s.words?.[0]?.start || 0;
      return time >= start && time < (s.words?.[s.words.length - 1]?.end || start + 5);
    });

    const startTime = targetSegment?.words?.[0]?.start || time;
    const element = document.getElementById(`live-seg-${startTime}`);

    if (element && transcriptEndRef.current?.parentElement) {
      const container = transcriptEndRef.current.parentElement;
      const targetScrollTop = element.offsetTop - (container.clientHeight / 4);
      container.scrollTo({
        top: Math.max(0, targetScrollTop),
        behavior: 'smooth'
      });
    }
  }, [segments]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      captureCancelled.current = true;
      handeFullStop();
    }
  }, [handeFullStop])

  const handleToggleRecord = useCallback(() => {
    if (isRecording) {
      // An extra impatient press on start must not pause the recording that just began.
      if (performance.now() - captureStartedAt.current < 1000) return;
      stopRecordingSession();
    } else {
      startRecordingSession();
    }
  }, [isRecording, startRecordingSession, stopRecordingSession]);

  const handleClearTranscript = useCallback(async () => {
    const isConfirmed = await confirm({
      title: "Xóa toàn bộ?",
      message: "Xóa toàn bộ nội dung ghi âm và tóm tắt hiện tại?",
      confirmText: "Xóa",
      type: "danger"
    });
    if (!isConfirmed) return;
    aiSessionIdRef.current = null;
    resetInsightRetry();
    resetTranscript();
    setSummaries([]);
    bufferTextRef.current = "";
    wordCountRef.current = 0;
  }, [resetTranscript, resetInsightRetry, confirm]);

  const handleSaveAndProcess = useCallback(async () => {
    if (!user) {
      toast.error("Vui lòng đăng nhập!");
      return;
    }
    if (saveInFlight.current || (!liveSessionIdRef.current && !confirmingRef.current)) return;
    saveInFlight.current = true;
    setIsUploading(true);

    try {
      await confirmingRef.current?.catch(() => { /* startRecordingSession shows the error. */ });
      if (!liveSessionIdRef.current) return;
      await stopRecordingSession();
      const recorder = mediaRecorderRef.current;
      const finalChunk = recorder && recorder.state !== "inactive"
        ? new Promise<void>(resolve => recorder.addEventListener("stop", () => resolve(), { once: true }))
        : Promise.resolve();
      handeFullStop();
      setNeedsPlayback(false);
      await finalChunk;

      // The local draft is written first; a live sync stuck on a lost connection must not block saving.
      await Promise.race([draftWriteRef.current, new Promise(resolve => setTimeout(resolve, 5000))]);
      let audioBlob: Blob;
      try {
        const { getDraftFull } = await import("../lib/indexedDB");
        const draft = await getDraftFull(draftIdRef.current);
        audioBlob = audioChunksRef.current.length
          ? new Blob(audioChunksRef.current, { type: audioChunksRef.current[0].type || "audio/webm" })
          : draft?.audioBlob ?? new Blob([], { type: "audio/webm" });
      } catch (err) {
        console.error("Failed to load audio from IndexedDB:", err);
        audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
      }
      if (extensionSessionId && !audioBlob.size) throw new Error("Chưa có dữ liệu âm thanh để lưu.");
      const extension = audioBlob.type.startsWith("audio/mp4") ? "m4a" : "webm";
      const fileName = `Live Meeting ${new Date().toLocaleString('vi-VN').replace(/[:/]/g, '-')}.${extension}`;
      const file = new File([audioBlob], fileName, { type: audioBlob.type || 'audio/webm' });

      // Keep the last buffered audio and transcript available if the upload fails.
      const finalSegments = latestStateRef.current.segments.map((s, idx) => ({
        id: `seg_${idx}_${Date.now()}`,
        start: s.words?.[0]?.start || 0,
        end: s.words?.[s.words.length - 1]?.end || 0,
        text: s.content,
        speakerId: `SPEAKER_${String(s.speaker).padStart(2, '0')}`,
        uncertain: s.speaker < 0 || s.uncertain === true,
        words: s.words || []
      }));

      // Ghép tóm tắt lại thành 1 chuỗi, kèm mốc thời gian [mm:ss] để MeetingDetail có thể parse
      const finalSummary = summaries
        .filter(s => !s.isLoading && !s.failed)
        .map(s => `[${formatTime(s.timestamp || 0)}] ${s.content}`)
        .join("\n\n");

      const draft = {
        userId: user.uid,
        title: meetingTitle.trim() || fileName,
        createdAt: recordingStartedAtRef.current,
        duration: latestStateRef.current.timer,
        segments: finalSegments,
        summary: finalSummary,
        speakers: speakersFromSegments(finalSegments),
        isDeleted: false,
        objectives: objectives.trim() || undefined,
        language,
        source: extensionSessionId ? "extension" as const : "live" as const,
        ...(extensionSessionId ? { extensionSessionId } : {}),
      };
      try {
        const { saveDraftMeta, appendAudioChunks } = await import("../lib/indexedDB");
        const chunks = audioChunksRef.current.slice(lastSavedChunkIndexRef.current);
        await appendAudioChunks(draftIdRef.current, chunks);
        lastSavedChunkIndexRef.current += chunks.length;
        await saveDraftMeta({ ...draft, id: draftIdRef.current });
      } catch (error) {
        console.warn("Không lưu được bản nháp trên thiết bị", error);
      }
      const audioUrl = uploadedAudioUrlRef.current ??= await uploadAudioToFirebase(file, user.uid);

      const meeting = {
        ...draft,
        id: liveSessionIdRef.current || draftIdRef.current,
        audioUrl,
        recordingDraftId: draftIdRef.current,
        recordingSavedAt: Date.now(),
        status: MEETING_STATUS.COMPLETED,
      } as const;
      try {
        const { saveDraftMeta } = await import("../lib/indexedDB");
        await saveDraftMeta({ ...draft, id: draftIdRef.current, audioUrl });
      } catch (error) {
        console.warn("Không lưu được liên kết audio của bản nháp", error);
      }
      const savedMeetingId = extensionSessionId
        ? await saveExtensionRecording(extensionSessionId, meeting, await user.getIdToken())
        : meeting.id;
      if (!extensionSessionId) await saveMeeting(meeting);
      recordingSaved.current = true;

      const completeProcessing = async () => {
        try {
          if (premiumRef.current) await postGemini({ mode: "speaker_names", text: "Đối chiếu tên sau khi lưu ghi âm", sessionId: `speakers-${savedMeetingId}`, aiMeeting: { kind: "meeting", id: savedMeetingId } });
        } catch (error) {
          toast.warning(error instanceof Error ? error.message : "Đã lưu audio, chưa đối chiếu được tên người nói");
        }

        // Queue the full-audio pass; failure must not discard the saved live transcript.
        try {
          const token = await user.getIdToken();
          const res = await fetch(`/api/meetings/${savedMeetingId}/refine`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
          if (!res.ok) toast.warning("Đã lưu cuộc họp. Chưa chạy được hậu xử lý; có thể thử lại trong chi tiết.");
        } catch { toast.warning("Đã lưu cuộc họp; hậu xử lý sẽ cần thử lại."); }
      };
      if (recorderLaunch) {
        void completeProcessing();
        return savedMeetingId;
      }
      await completeProcessing();
      onFinish();
      return savedMeetingId;

    } catch (e) {
      console.error(e);
      toast.error("Lỗi khi lưu: " + (e as Error).message);
    } finally {
      saveInFlight.current = false;
      setIsUploading(false);
    }
  }, [user, stopRecordingSession, handeFullStop, summaries, timer, language, meetingTitle, objectives, extensionSessionId, recorderLaunch, onFinish, toast]);

  const extensionRecorder = useExtensionRecorder({
    sessionId: extensionSessionId, extensionId: recorderExtensionId, launch: recorderLaunch,
    signedIn: Boolean(user), start: startRecordingSession, save: handleSaveAndProcess, onFinish,
  });
  const finishRecording = extensionRecorder.enabled ? extensionRecorder.requestFinish : handleSaveAndProcess;

  autoSaveOnLimit.current = () => {
    if (saveInFlight.current) return;
    toast.warning("Đã hết phút ghi âm. EzNoting đang dừng và lưu cuộc họp.");
    void finishRecording();
  };

  const formatTime = useCallback((s: number) => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
  }, []);

  return (
    <div className="flex flex-col h-screen bg-slate-50 overflow-hidden">
      <LiveHeader
        isUploading={isUploading}
        liveSessionId={allowance?.canUsePremium ? liveSessionId : null}
        isCopied={isCopied}
        onBack={() => {
          if (extensionRecorder.enabled || liveSessionIdRef.current || confirmingRef.current) void finishRecording();
          else onBack();
        }}
        onSave={finishRecording}
        onCopyShareLink={() => {
          const url = `${window.location.origin}/live/${liveSessionId}`;
          navigator.clipboard.writeText(url);
          setIsCopied(true);
          setTimeout(() => setIsCopied(false), 2000);
        }}
      />
      <LiveStatusBar
        timer={timer}
        remainingMinutesWarning={remainingMinutesWarning}
        formatTime={formatTime}
      />

      {allowance && !allowance.unlimited && allowance.freeMs + allowance.paidMs <= LOW_BALANCE_MS && (
        <p role="status" className="px-4 py-2 text-sm font-medium bg-amber-50 text-amber-900">
          Còn khoảng {Math.ceil((allowance.freeMs + allowance.paidMs) / 60_000)} phút ghi âm.
        </p>
      )}
      {isAllowanceReconnecting && (
        <p role="status" className="px-4 py-2 text-sm font-medium bg-amber-50 text-amber-900">
          Chưa xác nhận được hạn mức. EzNoting vẫn đang ghi và sẽ tự thử lại.
        </p>
      )}

      {/* BODY */}
      <div className="grid flex-1 grid-cols-1 grid-rows-[auto_auto_minmax(0,1fr)] gap-4 overflow-hidden p-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] md:grid-rows-[auto_minmax(0,1fr)] md:gap-6">
        <div className="flex min-w-0 flex-col gap-4 md:col-start-1 md:row-start-1">
          {connectionError && (
            <div className="bg-amber-50 border border-amber-200 text-amber-700 text-xs font-medium p-3 rounded-xl flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span className="flex-1">{connectionError}{isRecording && " EzNoting vẫn đang ghi âm."}</span>
              {isRecording && canRetryASR && (
                <button
                  onClick={() => { localASR.retryConnection(); remoteASR.retryConnection(); }}
                  className="shrink-0 rounded-lg bg-amber-600 hover:bg-amber-700 text-white px-3 py-1 font-semibold transition-colors cursor-pointer"
                >
                  Kết nối lại phiên âm
                </button>
              )}
            </div>
          )}

          {extensionRecorder.enabled ? (
            <div role="status" className={`rounded-xl px-4 py-3 text-sm font-medium ${extensionRecorder.failed ? "bg-amber-50 text-amber-900" : "bg-white text-slate-700"}`}>
              {extensionRecorder.status}
              {needsPlayback && (
                <button className="ml-3 font-semibold text-indigo-700" onClick={() => void audioContextRef.current?.resume()}>
                  Bật nghe âm thanh Meet
                </button>
              )}
            </div>
          ) : <LiveControls
            isListening={isRecording}
            startPhase={startPhase}
            volume={volume}
            captureSystemAudio={captureSystemAudio}
            onToggleRecord={handleToggleRecord}
            onToggleCaptureSystemAudio={toggleCaptureSystemAudio}
            canToggleSystemAudio={!isRecording && !startPhase}
          />}
        </div>
        <div className="flex rounded-xl bg-slate-200 p-1 md:hidden">
          <MobileTabBtn active={visibleMobileTab === 'transcript'} onClick={() => setMobileTab('transcript')} icon={AlignLeft} label="Hội thoại" />
          {extensionSessionId && <MobileTabBtn active={visibleMobileTab === "meet"} onClick={() => setMobileTab("meet")} icon={Users} label="Google Meet" />}
          {allowance?.canUsePremium && <MobileTabBtn active={visibleMobileTab === 'summary'} onClick={() => setMobileTab('summary')} icon={Sparkles} label="Tóm tắt" />}
        </div>
        <div className={`${visibleMobileTab === "transcript" ? "flex" : "hidden md:flex"} min-h-0 min-w-0 md:col-start-1 md:row-start-2`}>
          <TranscriptView segments={segments} interims={interims} onClear={handleClearTranscript} />
        </div>
        <aside className={`${visibleMobileTab === "transcript" ? "hidden md:flex" : "flex"} min-h-0 min-w-0 flex-col gap-4 md:col-start-2 md:row-start-1 md:row-span-2`}>
          {extensionSessionId && <div className={`${visibleMobileTab === "meet" ? "flex" : "hidden md:flex"} min-h-0 flex-1`}>
            <MeetActivityPanel sessionId={extensionSessionId} />
          </div>}
          {allowance?.canUsePremium ? <div className={`${visibleMobileTab === "summary" ? "flex" : "hidden md:flex"} min-h-0 flex-1`}>
            <LVSummaryPanel summaries={summaries} onScrollToSegment={scrollToLiveSegment} formatTime={formatTime} />
          </div> : !extensionSessionId && <p className="hidden rounded-xl bg-white p-4 text-sm text-slate-600 md:block">Live Insight. {PREMIUM_REQUIRED}</p>}
        </aside>
      </div>
    </div>
  );
}
