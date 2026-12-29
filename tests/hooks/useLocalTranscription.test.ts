import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { createElement, StrictMode } from "react";
import useLocalTranscription from "@/app/hooks/useLocalTranscription";
import { fetchAsrTicket } from "@/app/lib/asr-ticket-client";

vi.mock("@/app/lib/asr-ticket-client", () => ({ fetchAsrTicket: vi.fn() }));

// ---------------------------------------------------------------------------
// Mock WebSocket — mô phỏng đúng ngữ nghĩa browser (close event async)
// ---------------------------------------------------------------------------
class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  url: string;
  readyState = MockWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number; reason: string; wasClean: boolean }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: unknown[] = [];
  listeners = new Set<(event: { data: string }) => void>();
  addEventListener(_type: string, handler: (event: { data: string }) => void) { this.listeners.add(handler); }
  removeEventListener(_type: string, handler: (event: { data: string }) => void) { this.listeners.delete(handler); }
  receive(data: unknown) {
    const event = { data: JSON.stringify(data) };
    this.onmessage?.(event);
    for (const handler of this.listeners) handler(event);
  }

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: unknown) {
    this.sent.push(data);
  }

  // Browser dispatch close event ASYNC (task queue) -> mô phỏng bằng setTimeout 0
  close(code = 1000, reason = "") {
    if (this.readyState >= MockWebSocket.CLOSING) return;
    this.readyState = MockWebSocket.CLOSED;
    setTimeout(() => {
      this.onclose?.({ code, reason, wasClean: code === 1000 });
    }, 0);
  }

  // Test helpers
  simulateOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  simulateServerClose(code = 1006) {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason: "", wasClean: false });
  }
}

// ---------------------------------------------------------------------------
// Mock AudioContext (happy-dom không có Web Audio API)
// ---------------------------------------------------------------------------
class MockAudioContext {
  state = "running";
  sampleRate = 48000;
  destination = {};
  createMediaStreamSource() {
    return { connect: vi.fn() };
  }
  createScriptProcessor() {
    return { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null };
  }
  close() {
    return Promise.resolve();
  }
  resume() {
    return Promise.resolve();
  }
}

const fakeStream = { getTracks: () => [] } as unknown as MediaStream;
const lastInstance = () => MockWebSocket.instances[MockWebSocket.instances.length - 1];

describe("useLocalTranscription — WebSocket reconnect", () => {
  const originalWsDesc = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  const originalAcDesc = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");

  const setGlobal = (name: string, value: unknown) => {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  const restoreGlobal = (name: string, desc: PropertyDescriptor | undefined) => {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete (globalThis as Record<string, unknown>)[name];
  };

  beforeEach(() => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];
    vi.mocked(fetchAsrTicket).mockReset().mockResolvedValue("v1.test.ticket");
    setGlobal("WebSocket", MockWebSocket);
    setGlobal("AudioContext", MockAudioContext);
  });

  afterEach(() => {
    vi.useRealTimers();
    restoreGlobal("WebSocket", originalWsDesc);
    restoreGlobal("AudioContext", originalAcDesc);
  });

  it("requests shorter ASR frames and pauses for Meet recordings", async () => {
    const createProcessor = vi.spyOn(MockAudioContext.prototype, "createScriptProcessor");
    try {
      const { result } = renderHook(() => useLocalTranscription(undefined, undefined, { meetRecording: true }));
      await act(async () => result.current.startListening(fakeStream));
      expect(createProcessor).toHaveBeenCalledWith(4096, 1, 1);
      expect(new URL(lastInstance().url).searchParams.get("pause_seconds")).toBe("0.5");
    } finally {
      createProcessor.mockRestore();
    }
  });

  it("shows final text at once, then applies and corrects speaker labels", async () => {
    const onFinal = vi.fn();
    const { result } = renderHook(() => useLocalTranscription(onFinal));
    await act(async () => result.current.startListening(fakeStream));
    const socket = lastInstance();
    const url = new URL(socket.url);
    expect(url.searchParams.get("speaker_updates")).toBe("1");
    expect(url.searchParams.get("session")).toBeTruthy();
    const final = (id: number, words: string[], start: number) => ({
      protocol: 2, is_final: true, connection: "c1", utterance_id: id, speaker_scope: "s", channel: { alternatives: [{
        transcript: words.join(" "), speaker: -1,
        words: words.map((word, i) => ({ word, start: start + i * .3, end: start + i * .3 + .2, speaker: -1 })) }] },
    });
    const speakers = (utterances: Array<[number, number[]]>) => ({ type: "speakers", speaker_scope: "s",
      utterances: utterances.map(([utterance_id, labels]) => ({ connection: "c1", utterance_id, speakers: labels })) });
    const view = () => result.current.segments.map(s => [s.speaker, s.content, Boolean(s.pending)]);
    act(() => { socket.simulateOpen(); socket.receive({ type: "ready", protocol: 2, speaker_updates: true }); });

    act(() => socket.receive(final(0, ["xin", "chào"], 0)));
    expect(view()).toEqual([[-1, "Xin chào", true]]);
    expect(onFinal).not.toHaveBeenCalled();
    act(() => socket.receive(speakers([[0, [-1, -1]]])));
    expect(view()).toEqual([[-1, "Xin chào", false]]);
    act(() => socket.receive(final(1, ["chào", "bạn"], 5)));
    act(() => socket.receive(speakers([[0, [0, 0]], [1, [1, 0]]])));
    expect(view()).toEqual([[0, "Xin chào", false], [1, "Chào", false], [0, "Bạn", false]]);
    expect(onFinal.mock.calls.map(([event]) => event)).toEqual([
      { speaker: -1, content: "Xin chào" }, { speaker: 1, content: "Chào" }, { speaker: 0, content: "Bạn" }]);

    // No label in time: the sentence still reaches the live summary, once.
    act(() => socket.receive(final(2, ["tạm", "biệt"], 9)));
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onFinal).toHaveBeenLastCalledWith({ speaker: -1, content: "Tạm biệt" });
    act(() => socket.receive(speakers([[2, [0, 0]]])));
    expect(onFinal).toHaveBeenCalledTimes(4);
  });

  it("removes provisional text when the server decides it was not speech", async () => {
    const { result } = renderHook(() => useLocalTranscription());
    await act(async () => result.current.startListening(fakeStream));
    const socket = lastInstance();
    act(() => { socket.simulateOpen(); socket.receive({ type: "ready", protocol: 2, speaker_updates: true }); });
    act(() => socket.receive({ is_final: false, channel: { alternatives: [{ transcript: "vâng ạ" }] } }));
    expect(result.current.interimContent).toBe("Vâng ạ");
    act(() => socket.receive({ type: "discard", utterance_id: 0 }));
    expect(result.current.interimContent).toBe("");
  });

  it("keeps complete interim text, repeated finals, and the final flush on pause/resume", async () => {
    const onFinal = vi.fn();
    const { result } = renderHook(() => useLocalTranscription(onFinal), {
      wrapper: ({ children }) => createElement(StrictMode, null, children),
    });
    await act(async () => result.current.startListening(fakeStream));
    const socket = lastInstance();
    act(() => {
      socket.simulateOpen();
      socket.receive({ type: "ready", protocol: 2 });
    });
    const packet = (text: string, start: number, final = true) => ({
      protocol: 2, is_final: final, channel: { alternatives: [{ transcript: text, words: [
        { word: "Are", start, end: start + .2, speaker: 0 },
        { word: "ready?", start: start + .3, end: start + .5, speaker: 1 },
      ] }] },
    });
    act(() => socket.receive(packet("Are you ready? Let's begin.", 0, false)));
    expect(result.current.interimContent).toBe("Are you ready? let's begin.");
    act(() => socket.receive(packet("Are you ready? Let's begin.", 0)));
    expect(result.current.interimContent).toBe("");
    expect(result.current.segments[0].content).toBe("Are you ready? let's begin.");
    act(() => socket.receive(packet("Are you ready? Let's begin.", .6)));
    expect(result.current.segments[0].content).toBe("Are you ready? let's begin. Are you ready? let's begin.");

    let stopped!: Promise<void>;
    act(() => { stopped = result.current.stopListening(); });
    expect(socket.sent).toContain(JSON.stringify({ type: "flush" }));
    act(() => {
      socket.receive(packet("The last complete sentence.", 2));
      socket.receive({ type: "flushed" });
    });
    await act(async () => stopped);
    expect(result.current.segments.map(s => s.content).join(" ")).toContain("The last complete sentence.");
    expect(onFinal.mock.calls.map(([event]) => event.content)).toEqual([
      "Are you ready? let's begin.", "Are you ready? let's begin.", "The last complete sentence.",
    ]);
    expect(result.current.isListening).toBe(false);
    await act(async () => result.current.startListening(fakeStream, 3));
    act(() => lastInstance().receive(packet("Resume keeps the full text.", 3)));
    expect(result.current.segments.map(s => s.content).join(" ")).toContain("The last complete sentence. Resume keeps the full text.");
  });

  it("retry đúng 5 lần rồi báo lỗi vĩnh viễn (không kẹt ở 1/5)", async () => {
    const onPermanentError = vi.fn();
    const { result } = renderHook(() => useLocalTranscription(undefined, onPermanentError));

    await act(async () => {
      await result.current.startListening(fakeStream, 0, "vi");
    });
    expect(MockWebSocket.instances.length).toBe(1);

    // Server đóng 6 lần liên tiếp (lần đầu + 5 retry)
    const expected = ["1/5", "2/5", "3/5", "4/5", "5/5"];
    const delays = [1000, 2000, 4000, 8000, 16000];

    for (let i = 0; i < 5; i++) {
      act(() => {
        lastInstance().simulateServerClose(1006);
      });
      expect(result.current.connectionError).toContain(expected[i]);
      expect(result.current.isListening).toBe(true);

      await act(async () => {
        vi.advanceTimersByTime(delays[i]);
      });
      // Sau mỗi lần retry phải có socket MỚI (đây là bug cũ: kẹt ở 1/5)
      expect(MockWebSocket.instances.length).toBe(i + 2);
    }

    // Lần đóng thứ 6 -> vượt 5 lần thử -> vĩnh viễn
    act(() => {
      lastInstance().simulateServerClose(1006);
    });
    expect(result.current.connectionError).toContain("sau 5 lần thử");
    expect(result.current.connectionError).toContain("1006");
    expect(result.current.isListening).toBe(false);
    expect(onPermanentError).toHaveBeenCalledTimes(1);
    expect(onPermanentError).toHaveBeenCalledWith(1006);

    await act(async () => result.current.retryConnection());
    expect(MockWebSocket.instances.length).toBe(7);
    act(() => lastInstance().simulateOpen());
    expect(result.current.isListening).toBe(true);
    expect(result.current.connectionError).toBeNull();
  });

  it("kết nối lại thành công -> xóa banner và reset bộ đếm retry", async () => {
    const { result } = renderHook(() => useLocalTranscription());

    await act(async () => {
      await result.current.startListening(fakeStream, 0, "vi");
    });

    act(() => {
      lastInstance().simulateServerClose(1006);
    });
    expect(result.current.connectionError).toContain("(1/5)");

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    act(() => {
      lastInstance().simulateOpen();
    });
    expect(result.current.connectionError).toBeNull();

    // Close lần nữa sau khi đã mở lại -> phải quay về (1/5), không phải (2/5)
    act(() => {
      lastInstance().simulateServerClose(1006);
    });
    expect(result.current.connectionError).toContain("(1/5)");
  });

  it("stopListening chủ động -> KHÔNG retry", async () => {
    const { result } = renderHook(() => useLocalTranscription());

    await act(async () => {
      await result.current.startListening(fakeStream, 0, "vi");
    });
    act(() => {
      lastInstance().simulateOpen();
    });

    const instanceCount = MockWebSocket.instances.length;
    act(() => {
      result.current.stopListening();
    });
    // Kéo hết timer (kể cả close event async + heartbeat)
    await act(async () => {
      vi.advanceTimersByTime(120000);
    });

    expect(MockWebSocket.instances.length).toBe(instanceCount);
    expect(result.current.connectionError).toBeNull();
    expect(result.current.isListening).toBe(false);
  });

  it("close event đến MUỘN của socket cũ bị bỏ qua (race pause -> resume)", async () => {
    const { result } = renderHook(() => useLocalTranscription());

    await act(async () => {
      await result.current.startListening(fakeStream, 0, "vi");
    });
    act(() => {
      lastInstance().simulateOpen();
    });
    expect(MockWebSocket.instances.length).toBe(1);

    // Pause -> close event của #1 chỉ về SAU (async như browser)
    act(() => {
      result.current.stopListening();
    });
    // Resume ngay trước khi close event kịp fire
    await act(async () => {
      await result.current.startListening(fakeStream, 13, "vi");
    });
    expect(MockWebSocket.instances.length).toBe(2);

    // Close event cũ fire lúc này -> phải bị identity guard nuốt
    await act(async () => {
      vi.advanceTimersByTime(0);
    });

    expect(result.current.connectionError).toBeNull();
    expect(result.current.isListening).toBe(true);
    expect(MockWebSocket.instances.length).toBe(2);
  });

  it("mất mạng rồi có mạng lại (event online) -> kết nối ngay lập tức", async () => {
    const { result } = renderHook(() => useLocalTranscription());

    await act(async () => {
      await result.current.startListening(fakeStream, 0, "vi");
    });

    act(() => {
      lastInstance().simulateServerClose(1006);
    });
    expect(result.current.connectionError).toContain("(1/5)");
    expect(MockWebSocket.instances.length).toBe(1);

    // Có mạng trở lại TRƯỚC khi hết thời gian backoff 1000ms
    await act(async () => {
      window.dispatchEvent(new window.Event("online"));
    });

    expect(MockWebSocket.instances.length).toBe(2);

    // Kết nối mới mở thành công -> heartbeat chạy, không còn retry nào nữa
    act(() => {
      lastInstance().simulateOpen();
    });
    await act(async () => {
      vi.advanceTimersByTime(60000);
    });
    expect(MockWebSocket.instances.length).toBe(2);
    expect(result.current.connectionError).toBeNull();
  });

  it("unmount -> đóng socket, không retry mồ côi", async () => {
    const { result, unmount } = renderHook(() => useLocalTranscription());

    await act(async () => {
      await result.current.startListening(fakeStream, 0, "vi");
    });
    act(() => {
      lastInstance().simulateOpen();
    });

    unmount();
    await act(async () => {
      vi.advanceTimersByTime(120000);
    });

    expect(MockWebSocket.instances.length).toBe(1);
    expect(lastInstance().readyState).toBe(MockWebSocket.CLOSED);
  });

  it("gắn vé ASR mới vào URL ở mỗi lần kết nối, kể cả khi retry", async () => {
    vi.mocked(fetchAsrTicket).mockResolvedValueOnce("v1.first.sig").mockResolvedValueOnce("v1.second.sig");
    const { result } = renderHook(() => useLocalTranscription());
    await act(async () => result.current.startListening(fakeStream));
    expect(new URL(lastInstance().url).searchParams.get("ticket")).toBe("v1.first.sig");

    act(() => lastInstance().simulateServerClose(1006));
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(MockWebSocket.instances.length).toBe(2);
    expect(new URL(lastInstance().url).searchParams.get("ticket")).toBe("v1.second.sig");
    expect(fetchAsrTicket).toHaveBeenCalledTimes(2);
  });

  it("không có vé (chưa đăng nhập / API lỗi) vẫn kết nối, không kèm tham số ticket", async () => {
    vi.mocked(fetchAsrTicket).mockResolvedValue(null);
    const { result } = renderHook(() => useLocalTranscription());
    await act(async () => result.current.startListening(fakeStream));
    expect(MockWebSocket.instances.length).toBe(1);
    expect(new URL(lastInstance().url).searchParams.has("ticket")).toBe(false);
  });

  it("vé về sau khi đã dừng ghi thì không mở socket", async () => {
    let resolveTicket!: (ticket: string) => void;
    vi.mocked(fetchAsrTicket).mockImplementation(() => new Promise(r => { resolveTicket = r; }));
    const { result } = renderHook(() => useLocalTranscription());
    await act(async () => { void result.current.startListening(fakeStream); });
    await act(async () => result.current.stopListening());
    await act(async () => resolveTicket("v1.late.sig"));
    expect(MockWebSocket.instances.length).toBe(0);
  });
});
