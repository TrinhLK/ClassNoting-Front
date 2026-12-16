"use client";

import { useEffect, useRef, useState } from "react";

type RecorderMessage = {
  type: string;
  streamId?: string;
  detail?: string;
  meetingId?: string;
};

type RecorderPort = {
  postMessage: (message: Record<string, unknown>) => void;
  disconnect: () => void;
  onDisconnect: { addListener: (listener: () => void) => void };
  onMessage: { addListener: (listener: (message: RecorderMessage) => void) => void };
};

export function useExtensionRecorder({
  sessionId, extensionId, launch, signedIn, start, save, onFinish,
}: {
  sessionId?: string;
  extensionId?: string;
  launch?: string;
  signedIn: boolean;
  start: (streamId: string) => Promise<boolean | undefined>;
  save: () => Promise<string | undefined>;
  onFinish: (meetingId?: string) => void;
}) {
  const enabled = Boolean(sessionId && extensionId && launch);
  const portRef = useRef<RecorderPort | null>(null);
  const callbacks = useRef({ start, save, onFinish });
  callbacks.current = { start, save, onFinish };
  const savedId = useRef<string | undefined>(undefined);
  const saving = useRef<Promise<string | undefined> | null>(null);
  const starting = useRef<Promise<boolean | undefined> | null>(null);
  const [status, setStatus] = useState("Đang kết nối với extension…");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled || !signedIn) return;
    const runtime = (window as Window & { chrome?: { runtime?: {
      connect: (id: string, options: { name: string }) => RecorderPort;
      lastError?: unknown;
    } } }).chrome?.runtime;
    if (!runtime?.connect || !extensionId || !/^[a-p]{32}$/.test(extensionId)) {
      setStatus("Hãy mở trang ghi âm từ extension trên tab Google Meet.");
      setFailed(true);
      return;
    }

    let disposed = false;
    let finished = false;
    let reconnect: ReturnType<typeof setTimeout>;
    const send = (message: Record<string, unknown>) => {
      try { portRef.current?.postMessage(message); } catch { /* Port will reconnect. */ }
    };
    const timeout = setTimeout(() => {
      if (starting.current) return;
      setStatus("Chưa nhận được âm thanh. Hãy bấm Bắt đầu lại trong extension trên tab Meet.");
      setFailed(true);
    }, 45000);

    function connect() {
      if (disposed || finished || !runtime || !extensionId) return;
      let port: RecorderPort;
      try {
        port = runtime.connect(extensionId, { name: "classnoting-recorder" });
      } catch {
        reconnect = setTimeout(connect, 1500);
        return;
      }
      portRef.current = port;
      port.onDisconnect.addListener(() => {
        void runtime.lastError;
        if (portRef.current === port) portRef.current = null;
        if (!disposed && !finished) reconnect = setTimeout(connect, 750);
      });
      port.onMessage.addListener((message) => {
        if (disposed || port !== portRef.current) return;
        if (message.type === "connected") {
          send({ type: "ready" });
          void starting.current?.then((started) => send({ type: started ? "started" : "capture_failed" }));
        } else if (message.type === "capture" && message.streamId && !starting.current) {
          clearTimeout(timeout);
          setStatus("Đang bắt đầu ghi âm tab Meet…");
          starting.current = callbacks.current.start(message.streamId);
          void starting.current.then((started) => {
            if (disposed) return;
            setFailed(!started);
            setStatus(started ? "Đang ghi âm tab Google Meet." : "Ghi âm chưa bắt đầu. Xem thông báo lỗi rồi thử lại từ extension.");
            send({ type: started ? "started" : "capture_failed" });
          });
        } else if (message.type === "capture_failed") {
          clearTimeout(timeout);
          setFailed(true);
          setStatus("Chrome chưa cấp âm thanh tab. Hãy quay lại Meet và bấm Bắt đầu lại trong extension.");
        } else if (message.type === "stop") {
          setStatus("Đang dừng và lưu cuộc họp…");
          setFailed(false);
          if (!saving.current) {
            saving.current = (async () => {
              await starting.current;
              savedId.current ??= await callbacks.current.save();
              return savedId.current;
            })().finally(() => { saving.current = null; });
          }
          void saving.current.then((meetingId) => {
            if (disposed) return;
            if (!meetingId) {
              setStatus("Chưa lưu được bản ghi. Bạn có thể bấm Dừng & Lưu để thử lại.");
              setFailed(true);
            }
            send(meetingId ? { type: "saved", meetingId } : { type: "save_failed" });
          });
        } else if (message.type === "finished") {
          finished = true;
          callbacks.current.onFinish(message.meetingId);
        } else if (message.type === "finish_failed") {
          setStatus("Chưa kết xuất được cuộc họp. Hãy thử Dừng & Lưu lại.");
          setFailed(true);
        }
      });
      send({ type: "hello", sessionId, launch });
    }
    connect();
    // Keep the MV3 worker available for Stop while the recorder is running.
    const heartbeat = setInterval(() => send({ type: "heartbeat" }), 20000);
    return () => {
      disposed = true;
      clearTimeout(timeout);
      clearTimeout(reconnect);
      clearInterval(heartbeat);
      portRef.current?.disconnect();
      portRef.current = null;
    };
  }, [enabled, signedIn, sessionId, extensionId, launch]);

  function requestFinish() {
    try {
      if (!portRef.current) throw new Error();
      portRef.current.postMessage({ type: "finish" });
      setStatus("Đang kết xuất cuộc họp…");
      setFailed(false);
    } catch {
      setStatus("Đang mất kết nối với extension. Hãy thử Dừng & Lưu lại.");
      setFailed(true);
    }
  }

  return { enabled, status, failed, requestFinish };
}
