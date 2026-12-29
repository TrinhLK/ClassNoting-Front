"use client";
import { memo, useEffect, useMemo, useRef } from "react";
import { AlignLeft, Trash2 } from "lucide-react";
import { speakerOrdinals } from "../../lib/realtime-protocol";

interface TranscriptSegment {
  speaker: number;
  content: string;
  words?: { start: number; end: number; word: string }[];
  /** Chữ đã chốt, máy chủ đang xác định người nói. */
  pending?: boolean;
  [key: string]: unknown;
}

interface TranscriptViewProps {
  segments: TranscriptSegment[];
  /** Chữ tạm của từng nguồn âm thanh (mic, tab). */
  interims: string[];
  onClear: () => void;
}

const SPEAKER_COLORS = [
  "text-indigo-700",
  "text-emerald-700",
  "text-amber-700",
  "text-rose-700",
  "text-sky-700",
  "text-purple-700",
];

/** Cách đáy khung dưới mức này thì coi như người dùng đang theo dõi chữ mới. */
const FOLLOW_DISTANCE_PX = 120;

const SpeakerTurn = memo(function SpeakerTurn({ name, color, segments }: {
  name: string;
  color: string;
  segments: TranscriptSegment[];
}) {
  return (
    <li className="leading-relaxed text-slate-800">
      <span className={`font-semibold ${color}`}>{name}:</span>{" "}
      {segments.map((segment, index) => (
        <span key={index} id={`live-seg-${segment.words?.[0]?.start || 0}`}>
          {index > 0 && " "}
          {segment.content}
        </span>
      ))}
    </li>
  );
});

export default function TranscriptView({ segments, interims, onClear }: TranscriptViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);

  const turns = useMemo(() => {
    const ordinals = speakerOrdinals(segments);
    const result: { name: string; color: string; segments: TranscriptSegment[] }[] = [];
    segments.forEach((segment, index) => {
      const ordinal = ordinals.get(segment.speaker);
      const name = ordinal
        ? `Người nói ${ordinal}`
        : segment.pending ? "Đang nhận diện người nói" : "Chưa xác định";
      const last = result[result.length - 1];
      if (last?.name === name && index > 0) {
        last.segments.push(segment);
        return;
      }
      const color = ordinal ? SPEAKER_COLORS[(ordinal - 1) % SPEAKER_COLORS.length] : "text-slate-400";
      result.push({ name, color, segments: [segment] });
    });
    return result;
  }, [segments]);

  // Chỉ tự cuộn khi người dùng đang ở cuối khung, để không kéo họ khỏi đoạn đang đọc lại.
  useEffect(() => {
    const box = scrollRef.current;
    if (box && followRef.current) box.scrollTop = box.scrollHeight;
  }, [turns, interims]);

  return (
    <div className="bg-white rounded-2xl border shadow-sm flex flex-col flex-1 min-h-0 overflow-hidden transition-all">
      <div className="p-3 border-b bg-slate-50 flex items-center gap-2 shrink-0">
        <AlignLeft className="w-4 h-4 text-indigo-600" />
        <span className="text-xs font-bold text-slate-600 uppercase">Nội dung chi tiết</span>
        <button
          onClick={onClear}
          aria-label="Xóa nội dung"
          className="p-1.5 hover:bg-red-50 text-slate-400 hover:text-red-600 rounded-lg transition-colors"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const box = event.currentTarget;
          followRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < FOLLOW_DISTANCE_PX;
        }}
        className="flex-1 overflow-y-auto p-4 font-sans text-sm"
      >
        <ol className="space-y-3">
          {turns.map((turn, index) => (
            <SpeakerTurn key={index} {...turn} />
          ))}
        </ol>
        {interims.map((text, index) => (
          <p key={index} className="mt-3 leading-relaxed italic text-slate-400">
            {text} ...
          </p>
        ))}
      </div>
    </div>
  );
}
