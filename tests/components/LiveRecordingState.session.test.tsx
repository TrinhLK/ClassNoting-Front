import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import LiveRecordingState from "@/app/components/LiveRecordingState";
import { requestSegmentSummary, uploadAudioToFirebase } from "@/app/lib/api";
import { saveExtensionRecording } from "@/app/lib/extension-recording-client";

const transcription = vi.hoisted(() => ({
  onFinal: (() => {}) as (event: { speaker: number; content: string }) => void,
  listening: true,
  connectionError: null as string | null,
  retry: vi.fn(),
  start: vi.fn(),
}));
const recording = vi.hoisted(() => ({ user: null as { uid: string; getIdToken?: () => Promise<string> } | null, release: vi.fn(), pause: vi.fn() }));
vi.mock("@/app/hooks/useLocalTranscription", () => ({ default: (callback: (event: { speaker: number; content: string }) => void) => {
  transcription.onFinal = callback;
  return { segments: [], interimContent: "", isListening: transcription.listening,
    connectionError: transcription.connectionError, startListening: transcription.start, stopListening: vi.fn(), resetTranscript: vi.fn(), retryConnection: transcription.retry };
} }));
vi.mock("@/app/hooks/useRecordingAllowance", () => ({ useRecordingAllowance: () => ({ allowance: { unlimited: true, canUsePremium: true }, start: vi.fn(), stop: recording.release }) }));
vi.mock("@/app/lib/api", () => ({ requestSegmentSummary: vi.fn(), uploadAudioToFirebase: vi.fn(), postGemini: vi.fn() }));
vi.mock("@/app/context/AuthContext", () => ({ useAuth: () => ({ user: recording.user }) }));
vi.mock("@/app/lib/db", () => ({ saveMeeting: vi.fn(), updateLiveSession: vi.fn(), endLiveSession: vi.fn() }));
vi.mock("@/app/context/GlobalUIProvider", () => ({ useGlobalUI: () => ({
  toast: { warning: vi.fn(), error: vi.fn() }, confirm: vi.fn(async () => true),
}) }));
vi.mock("@/app/components/Live/TranscriptView", () => ({ default: ({ onClear }: { onClear: () => void }) => <button onClick={onClear}>Clear transcript</button> }));
vi.mock("@/app/components/Live/Controls", () => ({ default: ({ isListening, onToggleRecord }: { isListening: boolean; onToggleRecord: () => void }) =>
  <button onClick={onToggleRecord}>{isListening ? "Tạm dừng" : "Bắt đầu"}</button>,
}));
vi.mock("@/app/components/Live/Header", () => ({ default: () => null }));
vi.mock("@/app/components/Live/StatusBar", () => ({ default: () => null }));
vi.mock("@/app/components/Live/LVSummaryPanel", () => ({ default: () => null }));
vi.mock("@/app/components/Live/MeetActivityPanel", () => ({ default: () => null }));
vi.mock("@/app/lib/extension-recording-client", () => ({ saveExtensionRecording: vi.fn() }));
vi.mock("@/app/lib/indexedDB", () => ({
  getDraftFull: vi.fn(), saveDraftMeta: vi.fn(), appendAudioChunks: vi.fn(), deleteDraft: vi.fn(),
}));

beforeEach(() => {
  vi.useFakeTimers();
  transcription.listening = true;
  transcription.connectionError = null;
  recording.user = null;
  vi.clearAllMocks();
  vi.mocked(requestSegmentSummary).mockReset().mockResolvedValue("Summary");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("live segments retain ID through listening transitions, rotating on clear and new recording mount", async () => {
  const props = { onFinish: vi.fn(), onBack: vi.fn() };
  const first = render(<LiveRecordingState {...props} />);
  const segment = async () => {
    await act(async () => transcription.onFinal({ speaker: 0, content: "word ".repeat(81) }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  };
  await segment();
  await segment();
  transcription.listening = false;
  first.rerender(<LiveRecordingState {...props} />);
  transcription.listening = true;
  first.rerender(<LiveRecordingState {...props} />);
  await segment();
  const firstId = vi.mocked(requestSegmentSummary).mock.calls[0][1];
  expect(firstId).toMatch(/^live-[0-9a-f-]{36}$/);
  expect(vi.mocked(requestSegmentSummary).mock.calls.map(call => call[1])).toEqual([firstId, firstId, firstId]);
  await act(async () => fireEvent.click(screen.getByText("Clear transcript")));
  await segment();
  const clearedId = vi.mocked(requestSegmentSummary).mock.calls[3][1];
  expect(clearedId).not.toBe(firstId);
  expect(vi.mocked(requestSegmentSummary).mock.calls[3][2]).toBe("");
  first.unmount();
  render(<LiveRecordingState {...props} />);
  await segment();
  const newId = vi.mocked(requestSegmentSummary).mock.calls[4][1];
  expect(newId).not.toBe(firstId);
  expect(newId).not.toBe(clearedId);
});

it("keeps recording and allows ASR to reconnect without pausing or releasing the minutes", async () => {
  recording.user = { uid: "test" };
  const devices = { getUserMedia: vi.fn(async () => ({ getTracks: () => [] })) };
  vi.stubGlobal("navigator", { mediaDevices: devices });
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported = () => true;
    state = "inactive";
    start() { this.state = "recording"; }
    pause() { this.state = "paused"; recording.pause(); }
    stop() { this.state = "inactive"; }
  });
  vi.stubGlobal("AudioContext", class {
    createAnalyser() { return { frequencyBinCount: 1, getByteFrequencyData: vi.fn() }; }
    createMediaStreamSource() { return { connect: vi.fn() }; }
    close = vi.fn(async () => {});
  });

  const props = { onFinish: vi.fn(), onBack: vi.fn() };
  const view = render(<LiveRecordingState {...props} />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Bắt đầu" })));
  transcription.listening = false;
  transcription.connectionError = "Mất kết nối máy chủ phiên âm";
  view.rerender(<LiveRecordingState {...props} />);
  expect(screen.getByRole("button", { name: "Tạm dừng" })).toBeInTheDocument();
  expect(screen.getByText(/EzNoting vẫn đang ghi âm/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Kết nối lại phiên âm" }));
  expect(transcription.retry).toHaveBeenCalled();
  expect(devices.getUserMedia).toHaveBeenCalledOnce();
  expect(recording.pause).not.toHaveBeenCalled();
  expect(recording.release).not.toHaveBeenCalled();
  expect(props.onFinish).not.toHaveBeenCalled();
});

it("records the extension stream directly and saves its final chunk under the same Meet session", async () => {
  recording.user = { uid: "test", getIdToken: async () => "token" };
  const messages = { addListener: vi.fn() };
  const track = { stop: vi.fn() };
  const source = { getTracks: () => [track], getAudioTracks: () => [track] };
  const devices = { getUserMedia: vi.fn(async () => source), getDisplayMedia: vi.fn() };
  const send = vi.fn();
  vi.stubGlobal("chrome", { runtime: { connect: () => ({
    postMessage: send, onMessage: messages, onDisconnect: { addListener: vi.fn() }, disconnect: vi.fn(),
  }) } });
  vi.stubGlobal("navigator", { mediaDevices: devices });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })));
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("MediaRecorder", class extends EventTarget {
    static isTypeSupported = () => true;
    state = "inactive";
    ondataavailable?: (event: { data: Blob }) => void;
    start() { this.state = "recording"; }
    pause() { this.state = "paused"; }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob(["final audio"], { type: "audio/webm" }) });
      this.dispatchEvent(new Event("stop"));
    }
  });
  vi.stubGlobal("AudioContext", class {
    state = "running";
    destination = {};
    createAnalyser() { return { frequencyBinCount: 1, getByteFrequencyData: vi.fn() }; }
    createMediaStreamSource() { return { connect: vi.fn() }; }
    resume = vi.fn(async () => {});
    close = vi.fn(async () => {});
  });
  vi.mocked(uploadAudioToFirebase).mockResolvedValue("https://audio.test/recording");
  vi.mocked(saveExtensionRecording).mockResolvedValue("ext_session-a");

  const onFinish = vi.fn();
  render(<LiveRecordingState onFinish={onFinish} onBack={vi.fn()} extensionSessionId="session-a"
    recorderExtensionId={"a".repeat(32)} recorderLaunch="launch" initialCaptureSystemAudio />);
  const receive = messages.addListener.mock.calls[0][0];
  await act(async () => receive({ type: "connected" }));
  expect(send).toHaveBeenCalledWith({ type: "ready" });
  await act(async () => receive({ type: "capture", streamId: "chrome-tab-token" }));
  expect(devices.getUserMedia).toHaveBeenCalledExactlyOnceWith({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: "chrome-tab-token" } },
    video: false,
  });
  expect(devices.getDisplayMedia).not.toHaveBeenCalled();
  expect(transcription.start).toHaveBeenCalledExactlyOnceWith(source, 0, "vi");
  expect(send).toHaveBeenCalledWith({ type: "started" });
  await act(async () => receive({ type: "stop" }));
  expect(track.stop).toHaveBeenCalled();
  expect(vi.mocked(uploadAudioToFirebase).mock.calls[0][0].size).toBe("final audio".length);
  expect(saveExtensionRecording).toHaveBeenCalledWith("session-a", expect.objectContaining({
    audioUrl: "https://audio.test/recording", extensionSessionId: "session-a",
  }), "token");
  expect(onFinish).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledWith({ type: "saved", meetingId: "ext_session-a" });
  await act(async () => receive({ type: "finished", meetingId: "ext_session-a" }));
  expect(onFinish).toHaveBeenCalledWith("ext_session-a");
});

it("shows one summary outage notice and retries the same batch after cooldown", async () => {
  vi.mocked(requestSegmentSummary).mockRejectedValueOnce(Object.assign(new Error("limit"), {
    status: 429, code: "AI_USAGE_LIMIT", retryAt: Date.now() + 60_000,
  }));
  render(<LiveRecordingState onFinish={vi.fn()} onBack={vi.fn()} />);
  await act(async () => transcription.onFinal({ speaker: 0, content: "bản đầu ".repeat(45) }));
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(screen.getByText("EzNoting đang giới hạn số lượt tóm tắt.")).toBeInTheDocument();
  await act(async () => transcription.onFinal({ speaker: 0, content: "bản mới ".repeat(45) }));
  expect(requestSegmentSummary).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(requestSegmentSummary).toHaveBeenCalledTimes(2);
  expect(vi.mocked(requestSegmentSummary).mock.calls[1][0]).toBe(vi.mocked(requestSegmentSummary).mock.calls[0][0]);
  expect(screen.queryByText("EzNoting đang giới hạn số lượt tóm tắt.")).not.toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
  expect(vi.mocked(requestSegmentSummary).mock.calls[2][0]).toContain("bản mới");
});

it("stops automatic retries for a daily limit", async () => {
  vi.mocked(requestSegmentSummary).mockRejectedValueOnce(Object.assign(new Error("daily"), {
    status: 429, code: "AI_DAILY_LIMIT", retryAt: Date.now() + 3_600_000,
  }));
  render(<LiveRecordingState onFinish={vi.fn()} onBack={vi.fn()} />);
  for (let index = 0; index < 3; index++) {
    await act(async () => transcription.onFinal({ speaker: 0, content: "đang ghi ".repeat(50) }));
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
  }
  expect(requestSegmentSummary).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Đã hết hạn mức AI trong ngày/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Thử lại tóm tắt" })).toBeDisabled();
});

it("flushes on time during continuous speech and retains context through a silent update", async () => {
  vi.mocked(requestSegmentSummary).mockResolvedValueOnce("Đề xuất thứ sáu").mockResolvedValueOnce("");
  render(<LiveRecordingState onFinish={vi.fn()} onBack={vi.fn()} />);
  for (let i = 0; i < 6; i++) {
    await act(async () => transcription.onFinal({ speaker: 0, content: "ý " + i }));
    expect(requestSegmentSummary).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  }
  expect(requestSegmentSummary).toHaveBeenCalledTimes(1);
  expect(vi.mocked(requestSegmentSummary).mock.calls[0][0]).toContain("ý 5");
  for (const content of ["ừ", "Chốt thứ hai"]) {
    await act(async () => transcription.onFinal({ speaker: 1, content }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  }
  expect(vi.mocked(requestSegmentSummary).mock.calls[2][2]).toBe("Đề xuất thứ sáu");
});
