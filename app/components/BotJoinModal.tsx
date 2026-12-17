"use client";

import { useState, useEffect, useMemo, useRef } from 'react';
import Link from "next/link";
import { AlertCircle, Bot, Link as LinkIcon, CheckCircle, Video, Users, MessageSquare, LogOut, Tag } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useGlobalUI } from '../context/GlobalUIProvider';
import { storage } from "@/app/lib/firebase";
import { ref, uploadBytesResumable, getDownloadURL } from "firebase/storage";
import { saveMeeting, Meeting, ChatMessage, MeetingParticipant } from "@/app/lib/db";
import { MEETING_STATUS } from "../lib/constants";
import { buildBotName, detectProvider, validateMeetingUrl } from "../lib/meeting-links";
import { BOT_WAITING_ROOM_TIMEOUT_SECONDS, botFailureMessage } from "../lib/bot-join-status";
import Modal from "./ui/Modal";
import Input from "./ui/Input";
import Select from "./ui/Select";
import Button from "./ui/Button";
import Spinner from "./ui/Spinner";

type BotStatus = "idle" | "joining" | "waiting" | "connected" | "recording" | "paused" | "processing" | "completed" | "failed" | "cancelled";

const BOT_STATUS_LABELS: Record<BotStatus, string> = {
    idle: "",
    joining: "Đang kết nối Google Meet",
    waiting: "Đang chờ vào phòng",
    connected: "Bot đã vào phòng",
    recording: "Bot đã vào phòng",
    paused: "Bot đã vào phòng",
    processing: "Đang xử lý",
    completed: "Hoàn tất!",
    failed: "Bot gặp lỗi",
    cancelled: "Đã dừng bot",
};

export default function BotJoinModal({ isOpen, onClose, onUpdate }: { isOpen: boolean; onClose: () => void; onUpdate?: () => void }) {
    const { user } = useAuth();
    const { toast } = useGlobalUI();
    const [meetingUrl, setMeetingUrl] = useState("");
    const [title, setTitle] = useState("");
    const [loading, setLoading] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [showPersonalBot, setShowPersonalBot] = useState(false);
    const [stopAcknowledged, setStopAcknowledged] = useState<"cancel" | "export" | null>(null);
    const [botId, setBotId] = useState<string | null>(null);
    const [status, setStatus] = useState<BotStatus>("idle");
    const [statusDetails, setStatusDetails] = useState("Đang đợi kết nối...");
    const [pollWarning, setPollWarning] = useState(false);
    const [errorCode, setErrorCode] = useState<string>();
    const [authenticatedJoin, setAuthenticatedJoin] = useState(false);
    const stopRequested = useRef(false);
    const terminal = status === "completed" || status === "failed" || status === "cancelled";
    const canExport = status === "recording" || status === "paused";
    const [language, setLanguage] = useState<"vi" | "en">("vi");
    const [objectives, setObjectives] = useState("");
    const [googleEmailGroup, setGoogleEmailGroup] = useState("");
    const [googleCredentialId, setGoogleCredentialId] = useState("");
    const [participants, setParticipants] = useState<MeetingParticipant[]>([]);
    const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
    // Luồng kép: bấm "Tham gia" thì tự mở tab live extension (/ext/[id]) song song.
    const [openLiveParallel, setOpenLiveParallel] = useState(true);
    const [liveOpened, setLiveOpened] = useState(false);

    const provider = useMemo(() => detectProvider(meetingUrl.trim()), [meetingUrl]);
    const botName = useMemo(
        () => buildBotName(user?.displayName, user?.email),
        [user]
    );

    useEffect(() => {
        setShowPersonalBot(false);
        if (!isOpen || !user) return;
        const controller = new AbortController();
        void user.getIdToken().then(async token => {
            const res = await fetch("/api/personal-bots", {
                headers: { Authorization: `Bearer ${token}` },
                signal: controller.signal,
            });
            if (res.ok) {
                const result = await res.json();
                if (!controller.signal.aborted) setShowPersonalBot(result.enabled === true);
            }
        }).catch(() => undefined);
        return () => controller.abort();
    }, [isOpen, user]);

    const reset = () => {
        setBotId(null);
        setStatus("idle");
        setStatusDetails("Đang đợi kết nối...");
        setPollWarning(false);
        setErrorCode(undefined);
        setParticipants([]);
        setChatMessages([]);
        setLoading(false);
        setLeaving(false);
        setStopAcknowledged(null);
        setLiveOpened(false);
        stopRequested.current = false;
    };

    // Hỏi backend có phiên extension nào đang live cho link này không.
    // Có → tự mở tab live song song (ai nói gì + chat trực tiếp).
    // Không → chỉ có bot ghi, biên bản vẫn đầy đủ sau khi họp xong.
    useEffect(() => {
        if (!botId || terminal || !openLiveParallel || liveOpened || !user) return;
        let cancelled = false;
        const check = async () => {
            try {
                const token = await user.getIdToken().catch(() => null);
                if (!token || cancelled) return;
                const res = await fetch(
                    `/api/extension/live?meetingUrl=${encodeURIComponent(meetingUrl.trim())}`,
                    { headers: { Authorization: `Bearer ${token}` } }
                );
                if (cancelled) return;
                if (res.ok) {
                    const data = await res.json();
                    if (data.ok && data.sessionId) {
                        setLiveOpened(true);
                        window.open(`/ext/${data.sessionId}`, "_blank", "noopener");
                        toast.success("Đã mở tab ghi live song song.");
                    }
                }
            } catch {
                // Backend/ext chưa sẵn sàng — bỏ qua im lặng, bot vẫn ghi bình thường.
            }
        };
        check();
        const timer = setInterval(check, 10000);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [botId, terminal, openLiveParallel, liveOpened, user, meetingUrl, toast]);

    const handleClose = () => {
        // Đóng modal nhưng giữ bot chạy nền; reset khi mở lại từ đầu
        if (terminal && !leaving) reset();
        onClose();
    };

    const handleJoin = async () => {
        const url = meetingUrl.trim();
        if (!url) return toast.error("Vui lòng nhập link cuộc họp!");
        if (!user) return toast.error("Vui lòng đăng nhập!");
        if (!validateMeetingUrl(url)) return toast.error("Link không hợp lệ. Chỉ hỗ trợ Google Meet.");

        setLoading(true);
        setStatus("joining");
        try {
            const token = await user.getIdToken();
            const res = await fetch("/api/bots/join", {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    meetingUrl: url,
                    userId: user.uid,
                    userName: user.displayName,
                    userEmail: user.email,
                    language,
                    objectives: objectives.trim(),
                    title: title.trim() || `Ghi chú họp ${new Date().toLocaleDateString("vi-VN")}`,
                    googleEmailGroup: googleEmailGroup.trim() || undefined,
                    googleCredentialId: googleCredentialId.trim() || undefined,
                })
            });

            const data = await res.json();
            if (res.ok && data.success && data.botId) {
                setBotId(data.botId);
                setAuthenticatedJoin(data.authenticatedJoin === true);
                setStatusDetails("Bot đang mở link cuộc họp.");
                setLoading(false);
            } else {
                toast.error(`Lỗi: ${data.error || "Không thể mời bot"}`);
                setLoading(false);
                setStatus("idle");
            }
        } catch (e) {
            console.error(e);
            toast.error("Lỗi kết nối server.");
            setLoading(false);
            setStatus("idle");
        }
    };

    const handleLeave = async () => {
        if (!botId || leaving || stopAcknowledged) return;
        const stopMode = canExport ? "export" : "cancel";
        stopRequested.current = true;
        setLeaving(true);
        try {
            const res = await fetch("/api/bots/leave", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ botId }),
                signal: AbortSignal.timeout(15000),
            });
            if (res.ok) {
                setStopAcknowledged(stopMode);
            } else {
                stopRequested.current = false;
                if (res.status === 409 || res.status === 504) {
                    toast.info("Dịch vụ chưa xác nhận lệnh dừng. EzNoting đang kiểm tra trạng thái bot.");
                } else {
                    toast.error("Không gửi được lệnh dừng bot. Vui lòng thử lại.");
                }
            }
        } catch (e) {
            stopRequested.current = false;
            console.error(e);
            toast.info("Chưa nhận được xác nhận dừng. EzNoting đang kiểm tra trạng thái bot.");
        } finally {
            setLeaving(false);
        }
    };

    // Polling Effect
    useEffect(() => {
        if (!botId || !user || terminal) return;
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout>;
        let consecutiveErrors = 0;
        const controller = new AbortController();

        const checkStatus = async () => {
            try {
                const params = new URLSearchParams({ botId, userId: user.uid });
                const res = await fetch(`/api/bots/status?${params}`, { signal: controller.signal, cache: "no-store" });
                if (cancelled) return;

                if (!res.ok) {
                    if (res.status === 404) {
                        setPollWarning(false);
                        setStatus("failed");
                        setStatusDetails("Không tìm thấy phiên bot trên dịch vụ ghi âm.");
                        return;
                    }
                    throw new Error(`Bot status HTTP ${res.status}`);
                }

                const data = await res.json();
                if (cancelled) return;
                consecutiveErrors = 0;
                setPollWarning(false);

                if (data.status === 'failed' || data.error) {
                    const cancelledByUser = stopRequested.current && data.errorCode === "EXITING_MEETING_BEFORE_RECORD";
                    setStatus(cancelledByUser ? "cancelled" : "failed");
                    setStatusDetails(data.error || "Bot không thể tham gia cuộc họp.");
                    setErrorCode(cancelledByUser ? undefined : data.errorCode);
                    return;
                }

                // Cập nhật speaker + chat live (chỉ đọc)
                if (Array.isArray(data.participants)) setParticipants(data.participants);
                if (Array.isArray(data.chatMessages)) setChatMessages(data.chatMessages);

                if (data.status) {
                    // Update Status Text
                    if (data.status === 'call_ended' || data.status === 'completed') {
                        setStatus("completed");

                        // [HYBRID FIX] Server sends data, Client saves it to Firestore
                        if (data.shouldSave && data.meetingData) {
                            try {
                                let finalMeetingData = { ...data.meetingData };
                                if (objectives.trim()) {
                                    finalMeetingData.objectives = objectives.trim();
                                }
                                if (title.trim()) {
                                    finalMeetingData.title = title.trim();
                                }

                                // [NEW] Upload Audio lên Firebase Storage (nếu có URL từ S3)
                                if (finalMeetingData.audioUrl && finalMeetingData.audioUrl.startsWith("http")) {
                                    setStatusDetails("Đang tải file ghi âm lên Cloud...");

                                    // [CORS FIX] Dùng Proxy để tải file (tránh lỗi Failed to fetch)
                                    const proxyUrl = `/api/proxy-file?url=${encodeURIComponent(finalMeetingData.audioUrl)}`;
                                    const response = await fetch(proxyUrl);

                                    if (!response.ok) throw new Error(`Proxy Fetch Error: ${response.status}`);

                                    const blob = await response.blob();

                                    // File path: users/{userId}/uploads/{filename} (Match existing convention)
                                    const storageRef = ref(storage, `users/${user.uid}/uploads/meetingbaas_${finalMeetingData.id}.mp3`);
                                    const uploadTask = await uploadBytesResumable(storageRef, blob);
                                    const downloadURL = await getDownloadURL(uploadTask.ref);

                                    finalMeetingData.audioUrl = downloadURL; // Replace S3 URL with Firebase URL

                                    // [HYBRID PIPELINE] Gọi Server Python để Transcribe + Diarize
                                    // Input: URL file + Bot Diarization
                                    // [HYBRID PIPELINE] Gọi Server Python để Transcribe + Diarize (ASYNC)
                                    try {
                                        setStatusDetails("Đang gửi lệnh xử lý sang Server Local...");

                                        let diarizationPayload = finalMeetingData.diarization;
                                        if (typeof diarizationPayload === 'string' && diarizationPayload.startsWith('http')) {
                                            try {
                                                // Dùng Proxy để bypass CORS
                                                const proxyUrl = `/api/proxy-file?url=${encodeURIComponent(diarizationPayload)}`;
                                                const dRes = await fetch(proxyUrl);

                                                if (dRes.ok) {
                                                    const text = await dRes.text();

                                                    try {
                                                        // 1. Try parsing as standard JSON Array
                                                        diarizationPayload = JSON.parse(text);
                                                    } catch (jsonErr) {
                                                        // 2. If valid JSON fails, try NDJSON (Newline Delimited JSON)
                                                        // Example: {"a":1}\n{"b":2}
                                                        diarizationPayload = text.trim().split('\n')
                                                            .map(line => {
                                                                try { return JSON.parse(line); } catch (e) { return null; }
                                                            })
                                                            .filter(item => item !== null);
                                                    }

                                                } else {
                                                    console.warn("❌ Failed to fetch Diarization JSON via Proxy:", dRes.status);
                                                    diarizationPayload = [];
                                                }
                                            } catch (err) {
                                                console.warn("❌ Diarization Fetch Error:", err);
                                                diarizationPayload = [];
                                            }
                                        }

                                        // Dynamic Import để tránh lỗi SSR
                                        const { startHybridTranscriptionJob } = await import("../lib/api");
                                        const jobId = await startHybridTranscriptionJob(downloadURL, diarizationPayload, language);

                                        if (jobId) {
                                            finalMeetingData.jobId = jobId;
                                            finalMeetingData.status = MEETING_STATUS.TRANSCRIBING;
                                            finalMeetingData.segments = []; // Chưa có segment

                                            toast.success("Đã gửi xử lý AI! Hệ thống sẽ tự cập nhật khi xong.");
                                        }

                                    } catch (pyErr) {
                                        console.error("Hybrid Job Failed:", pyErr);
                                        toast.warning("Server Local lỗi/tắt. Không thể xử lý transcript.");
                                        finalMeetingData.status = MEETING_STATUS.FAILED;
                                        finalMeetingData.errorMessage = "Server Local (transcribe+diarize) không khả dụng.";
                                    }
                                }

                                setStatusDetails("Đang lưu biên bản...");
                                await saveMeeting(finalMeetingData as Meeting);
                                toast.success("Đã kết xuất biên bản thành công!");
                                setTimeout(() => {
                                    reset();
                                    onClose();
                                    if (onUpdate) onUpdate();
                                }, 1500);
                            } catch (error) {
                                console.error("Save Error:", error);
                                toast.error("Lỗi khi lưu dữ liệu!");
                            }
                        } else if (data.saved) {
                            toast.success("Đã xong!");
                            setTimeout(() => {
                                reset();
                                onClose();
                                if (onUpdate) onUpdate();
                            }, 1500);
                        }
                    } else if (data.errorCode) {
                        setStatus("processing");
                        setStatusDetails(botFailureMessage(data.errorCode));
                    } else if (data.status === "in_call_recording" || data.status === "recording_resumed") {
                        setStatus("recording");
                        setStatusDetails("Đang ghi âm cuộc họp.");
                    } else if (data.status === "in_call_not_recording" || data.status === "recording_paused") {
                        setStatus(data.status === "recording_paused" ? "paused" : "connected");
                        setStatusDetails(data.status === "recording_paused" ? "Đang tạm dừng ghi âm." : "Đang chuẩn bị ghi âm.");
                    } else if (data.status === "in_waiting_room" || data.status === "in_waiting_for_host") {
                        setStatus("waiting");
                        setStatusDetails("Bot đang chờ Google Meet cho phép vào phòng. Hãy nhờ chủ trì kiểm tra yêu cầu tham gia.");
                    } else if (["joining", "joining_call", "pending", "queued", "retrying"].includes(data.status)) {
                        setStatus("joining");
                        setStatusDetails(data.status === "retrying"
                            ? "Dịch vụ đang thử kết nối lại."
                            : data.status === "joining_call" ? "Bot đang mở link cuộc họp." : "Dịch vụ đang chuẩn bị bot.");
                    } else if (["transcribing", "processing", "recording_succeeded", "awaiting_reconciliation"].includes(data.status)) {
                        setStatus("processing");
                        setStatusDetails(data.status === "transcribing" ? "Đang chuyển giọng nói thành văn bản." : "Đang chuẩn bị bản ghi.");
                    } else if (data.status === "recording_failed") {
                        setStatus("processing");
                        setStatusDetails("Đang xác nhận nguyên nhân bot dừng ghi âm.");
                    }
                }
            } catch (err) {
                if (!cancelled) {
                    console.error("[Polling] Error:", err);
                    consecutiveErrors += 1;
                    if (consecutiveErrors >= 3) setPollWarning(true);
                }
            } finally {
                if (!cancelled) timer = setTimeout(checkStatus, 5000);
            }
        };

        checkStatus();
        return () => {
            cancelled = true;
            controller.abort();
            clearTimeout(timer);
        };
    }, [botId, terminal, user, onClose, onUpdate, toast]);

    const stopping = !terminal && stopAcknowledged !== null;
    const waitingForStop = stopping && (stopAcknowledged === "cancel" || status !== "processing");

    return (
        <Modal
            isOpen={isOpen}
            onClose={handleClose}
            title="Ghi chú cuộc họp"
            description="Bot sẽ tham gia cuộc họp trên Google Meet, nhận diện người nói và lưu lại khung chat."
            icon={<Bot className="w-5 h-5" />}
            size="lg"
        >
            {botId ? (
                <div className="space-y-5 py-2">
                    <div className="text-center space-y-3">
                        {status === 'failed' ? (
                            <AlertCircle className="w-10 h-10 text-red-600 mx-auto" />
                        ) : terminal ? (
                            <div className="w-20 h-20 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
                                <CheckCircle className="w-10 h-10" />
                            </div>
                        ) : (
                            <div className="flex items-center justify-center">
                                <Spinner size="xl" intent="primary" />
                            </div>
                        )}

                        <div>
                            <h3 className="text-xl font-bold text-slate-800">
                                {waitingForStop
                                    ? stopAcknowledged === "cancel" ? "Đã gửi lệnh hủy" : "Đã gửi lệnh rời phòng"
                                    : BOT_STATUS_LABELS[status]}
                            </h3>
                            {status !== "completed" && (
                                <p role="status" className="text-slate-600 font-medium mt-2">
                                    {waitingForStop ? "Đang chờ dịch vụ xác nhận bot đã dừng. Bạn có thể đóng cửa sổ này." : statusDetails}
                                </p>
                            )}
                            {!stopping && status === "waiting" && (
                                <p className="text-sm text-slate-500 mt-2">
                                    {authenticatedJoin ? "Yêu cầu có thể hiện theo tên tài khoản Google của bot." : `Tên khách: “${botName}”.`}
                                    {" "}Bot chờ tối đa {BOT_WAITING_ROOM_TIMEOUT_SECONDS / 60} phút ở bước này.
                                </p>
                            )}
                            {pollWarning && <p role="status" className="text-sm text-amber-700 mt-2">Tạm thời chưa cập nhật được trạng thái. EzNoting đang thử lại.</p>}
                            <p className="text-xs text-slate-400 mt-1 font-mono">ID: {botId.split('-')[0]} · {botName}</p>
                            {errorCode && <p className="text-xs text-slate-500 mt-1 font-mono break-words">{errorCode}</p>}
                        </div>

                        {status === 'recording' && (
                            <div className="bg-red-50 text-red-600 px-4 py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2">
                                <div className="w-2 h-2 bg-red-600 rounded-full animate-ping" />
                                Đang Ghi Âm
                            </div>
                        )}
                    </div>

                    {/* Live: người tham gia + chat (chỉ đọc) */}
                    {(canExport || status === 'connected') && (
                        <div className="grid md:grid-cols-2 gap-3">
                            <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/50">
                                <p className="text-xs font-bold uppercase text-slate-500 mb-2 flex items-center gap-1.5">
                                    <Users className="w-3.5 h-3.5" /> Người đang trong phòng ({participants.length})
                                </p>
                                {participants.length === 0 ? (
                                    <p className="text-xs text-slate-400 italic">Chưa thấy người tham gia...</p>
                                ) : (
                                    <ul className="space-y-1.5 max-h-40 overflow-y-auto">
                                        {participants.map((p, i) => (
                                            <li key={`${p.name}-${i}`} className="text-sm font-medium text-slate-700 flex items-center gap-2">
                                                <span className="w-6 h-6 rounded-full bg-indigo-100 text-indigo-700 text-[11px] font-bold flex items-center justify-center shrink-0">
                                                    {p.name.charAt(0).toUpperCase()}
                                                </span>
                                                <span className="truncate">{p.displayName || p.name}</span>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                            <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/50">
                                <p className="text-xs font-bold uppercase text-slate-500 mb-2 flex items-center gap-1.5">
                                    <MessageSquare className="w-3.5 h-3.5" /> Chat cuộc họp · chỉ đọc ({chatMessages.length})
                                </p>
                                {chatMessages.length === 0 ? (
                                    <p className="text-xs text-slate-400 italic">Chưa có tin nhắn nào. Tin nhắn do bạn/người khác gửi trong phòng sẽ hiện ở đây.</p>
                                ) : (
                                    <ul className="space-y-2 max-h-40 overflow-y-auto">
                                        {chatMessages.slice(-30).map((m) => (
                                            <li key={m.id} className="text-xs">
                                                <span className="font-bold text-slate-700">{m.sender}</span>
                                                <span className="text-slate-400"> · {new Date(m.timestamp).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}</span>
                                                <p className="text-slate-600 mt-0.5 break-words">{m.text}</p>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                        </div>
                    )}

                    <div className="flex flex-col sm:flex-row gap-2">
                        {terminal && status !== "completed" && (
                            <Button onClick={reset} disabled={leaving} className="flex-1">Quay lại link cuộc họp</Button>
                        )}
                        {!stopping && (canExport || ["joining", "waiting", "connected"].includes(status)) && (
                            <Button variant="danger" onClick={handleLeave} loading={leaving} className="flex-1" leftIcon={<LogOut className="w-4 h-4" />}>
                                {canExport ? "Rời phòng & kết xuất" : status === "connected" ? "Rời phòng" : "Hủy yêu cầu tham gia"}
                            </Button>
                        )}
                        {!terminal && (
                            <button
                                onClick={handleClose}
                                className="text-slate-400 hover:text-slate-600 text-sm hover:underline py-2"
                            >
                                {stopping ? "Về danh sách cuộc họp" : "Ẩn xuống nền (Bot vẫn chạy)"}
                            </button>
                        )}
                    </div>
                </div>
            ) : (
                <div className="space-y-4">
                    {showPersonalBot && (
                        <Link href="/personal-bots" className="block rounded-lg border border-indigo-200 px-3 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">
                            Đặt lịch với bot cá nhân
                        </Link>
                    )}
                    <Input
                        label="Tiêu đề ghi chú"
                        placeholder={`Ghi chú họp ${new Date().toLocaleDateString("vi-VN")}`}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        leftIcon={<Tag className="w-4 h-4" />}
                    />

                    <div>
                        <Input
                            label="Link cuộc họp (Google Meet)"
                            placeholder="https://meet.google.com/..."
                            value={meetingUrl}
                            onChange={(e) => setMeetingUrl(e.target.value)}
                            leftIcon={<LinkIcon className="w-4 h-4" />}
                        />
                        {meetingUrl.trim() && (
                            <p className={`text-xs mt-1.5 font-medium ${provider ? "text-emerald-600" : "text-red-500"}`}>
                                {provider
                                    ? `✓ Nhận diện: Google Meet — Bot sẽ tham gia với tên “${botName}”`
                                    : "✕ Link chưa đúng định dạng Google Meet"}
                            </p>
                        )}
                    </div>

                    <Select
                        label="Ngôn ngữ ghi âm"
                        value={language}
                        onChange={(e) => setLanguage(e.target.value as "vi" | "en")}
                        options={[
                            { value: "vi", label: "🇻🇳 Tiếng Việt" },
                            { value: "en", label: "🇬🇧 English" },
                        ]}
                    />

                    <div>
                        <label className="block text-xs font-bold text-slate-500 uppercase mb-1.5 ml-1">Mục tiêu cuộc họp (Objectives)</label>
                        <textarea
                            value={objectives}
                            onChange={(e) => setObjectives(e.target.value)}
                            placeholder="Ví dụ: Chốt ngân sách marketing Q3, phân công phát triển tính năng mới..."
                            rows={3}
                            className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none font-medium text-slate-700 text-sm resize-none"
                        />
                    </div>

                    <div className="grid sm:grid-cols-2 gap-3">
                        <Input
                            label="Email group Google (họp nội bộ — ưu tiên)"
                            placeholder="vd: bots@congty.com"
                            value={googleEmailGroup}
                            onChange={(e) => setGoogleEmailGroup(e.target.value)}
                            leftIcon={<Users className="w-4 h-4" />}
                        />
                        <Input
                            label="Credential ID (hoặc để trống)"
                            placeholder="Pin 1 tài khoản bot cụ thể"
                            value={googleCredentialId}
                            onChange={(e) => setGoogleCredentialId(e.target.value)}
                            leftIcon={<Users className="w-4 h-4" />}
                        />
                    </div>
                    <p className="text-[11px] text-slate-500 -mt-2">
                        Để trống để dùng cấu hình mặc định. Với phòng nội bộ, có thể chọn nhóm email hoặc ID tài khoản Google đã liên kết (SAML SSO).
                    </p>

                    <label className="flex items-start gap-2.5 p-3 rounded-xl border border-emerald-200 bg-emerald-50 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={openLiveParallel}
                            onChange={(e) => setOpenLiveParallel(e.target.checked)}
                            className="mt-0.5 w-4 h-4 accent-emerald-600"
                        />
                        <span className="text-xs text-slate-700 leading-relaxed">
                            <span className="font-bold text-emerald-800">Mở ghi live song song</span> — nếu bạn
                            đang ở trong phòng này trên Chrome (extension đã đăng nhập), hệ thống tự mở
                            tab live (ai nói gì + chat trực tiếp) ngay khi bấm Tham gia.
                            <span className="text-slate-500"> Không ở trong phòng / extension chưa đăng nhập
                            thì chỉ có bot ghi — biên bản vẫn đầy đủ sau khi họp xong.</span>
                        </span>
                    </label>

                    <div className="text-xs text-slate-600 bg-indigo-50 p-3 rounded-xl border border-indigo-100 leading-relaxed">
                        Bot dùng tên <span className="font-bold">“{botName}”</span> khi vào như khách. Với tài khoản Google liên kết, chủ trì nên kiểm tra cả tên của tài khoản đó.
                        Khung chat trong phòng <span className="font-semibold">chỉ đọc</span> — bạn nhắn trực tiếp trong Google Meet, bot tự lưu lại.
                    </div>
                    <p className="text-xs text-slate-500 italic">
                        Nếu phòng cần duyệt, hãy báo chủ trì kiểm tra yêu cầu tham gia.
                    </p>
                    <div className="text-[11px] sm:text-xs text-slate-600 bg-blue-50 p-3 rounded-xl border border-blue-100 leading-relaxed mt-2">
                        <span className="font-semibold text-blue-700">Lưu ý cho Google Workspace/Edu:</span> Nếu bot không thể tham gia, quản trị viên có thể cần cấp quyền. <a href="https://guide.fireflies.ai/articles/7581948912-how-to-invite-fireflies-to-google-meet-meetings" target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:text-blue-800 hover:underline font-medium">Xem hướng dẫn</a>
                    </div>

                    <Button variant="primary" onClick={handleJoin} loading={loading} disabled={meetingUrl.trim() !== "" && !provider} className="w-full" leftIcon={loading ? undefined : <Video className="w-4 h-4" />}>
                        {loading ? "Đang kết nối..." : "Tham gia"}
                    </Button>
                </div>
            )}
        </Modal>
    );
}
