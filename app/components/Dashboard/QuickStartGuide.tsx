"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight, BookOpen, ChevronDown, FileText, List, Mic,
  MonitorPlay, Save, Share2, Sparkles,
} from "lucide-react";
import { cn } from "@/app/lib/cn";
import { PREMIUM_REQUIRED } from "@/app/lib/minute-plan";
import Button from "../ui/Button";

const illustrations = {
  liveEntry: { src: "/guide/live-entry.webp", width: 182, height: 58, alt: "Nút Ghi âm trực tiếp trên trang cuộc họp" },
  startRecording: { src: "/guide/start-recording.webp", width: 239, height: 54, alt: "Nút đỏ Bắt đầu ghi âm trong cửa sổ cấu hình" },
  microphone: { src: "/guide/microphone.webp", width: 90, height: 75, alt: "Nút mic tròn màu đỏ trên màn hình ghi âm" },
  captureTab: { src: "/guide/capture-tab.webp", width: 133, height: 46, alt: "Nút Thu âm Tab ở góc trên bên phải khung ghi âm" },
  tabAudio: { src: "/guide/tab-audio.webp", width: 169, height: 32, alt: "Tùy chọn Share with tab audio trong cửa sổ chọn tab" },
  summarize: { src: "/guide/summarize.webp", width: 126, height: 44, alt: "Nút Tóm tắt lại trên thanh công cụ cuộc họp" },
  useTemplate: { src: "/guide/use-template.webp", width: 228, height: 62, alt: "Nút cam Sử dụng mẫu này ở cuối cửa sổ chọn mẫu" },
  shareDownload: { src: "/guide/share-download.webp", width: 213, height: 42, alt: "Hai nút Chia sẻ và Tải xuống trong chi tiết cuộc họp" },
};

const topics = [
  {
    id: "room",
    label: "Họp trực tiếp",
    icon: Mic,
    steps: [
      { label: "Ghi âm trực tiếp", icon: Mic, body: "Đặt tên cuộc họp, chọn ngôn ngữ rồi bấm Bắt đầu ghi âm.", images: ["liveEntry", "startRecording"] },
      { label: "Bật mic", icon: Mic, body: "Bấm nút mic màu đỏ và cho phép trình duyệt dùng mic. Lời nói sẽ hiện thành chữ khi bạn ghi.", tone: "record", images: ["microphone"] },
      { label: "Dừng & Lưu", icon: Save, body: "Khi họp xong, bấm Dừng & Lưu (Lưu trên điện thoại) để giữ bản ghi." },
    ],
  },
  {
    id: "tab",
    label: "Họp online",
    icon: MonitorPlay,
    steps: [
      { label: "Ghi âm trực tiếp", icon: Mic, body: "Mở cuộc họp online trong một tab khác trên máy tính. Tại EzNoting, đặt tên và bấm Bắt đầu ghi âm.", images: ["liveEntry", "startRecording"] },
      { label: "Thu âm Tab", icon: MonitorPlay, body: "Bật Thu âm Tab rồi bấm mic đỏ. Chọn đúng tab cuộc họp, bật chia sẻ âm thanh và cho phép dùng mic.", images: ["captureTab", "microphone", "tabAudio"] },
      { label: "Dừng & Lưu", icon: Save, body: "Bấm Dừng & Lưu khi kết thúc. Trong lúc họp, dùng Share Live để lấy link theo dõi nếu nút này xuất hiện." },
    ],
  },
  {
    id: "minutes",
    label: "Tạo biên bản",
    icon: FileText,
    steps: [
      { label: "Cuộc họp của tôi", icon: List, body: "Mở bản ghi đã lưu từ danh sách cuộc họp." },
      { label: "Tóm tắt lại", icon: Sparkles, body: "Bấm Tóm tắt lại. Chọn mẫu có sẵn, tạo mẫu mới hoặc tải mẫu Word lên, rồi bấm Sử dụng mẫu này.", images: ["summarize", "useTemplate"] },
      { label: "Chia sẻ · Tải xuống", icon: Share2, body: "Khi biên bản đã sẵn sàng, sao chép link chia sẻ hoặc chọn định dạng để tải file.", images: ["shareDownload"] },
    ],
  },
] as const;

function Step({
  position, step,
}: { position: number; step: (typeof topics)[number]["steps"][number] }) {
  const { label, icon: Icon, body } = step;
  return (
    <li className="flex min-w-0 items-start gap-3 rounded-xl border border-slate-200/80 bg-white p-3">
      <span aria-hidden="true" className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-primary-100 text-xs font-bold text-primary-800">
        {position}
      </span>
      <div className="min-w-0">
        <div className={cn(
          "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm font-semibold",
          "tone" in step ? "bg-red-50 text-red-700" : "bg-slate-100 text-slate-800",
        )}>
          <Icon aria-hidden="true" className="size-4 shrink-0" /> {label}
        </div>
        <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{body}</p>
        {"images" in step && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {step.images.map((image) => {
              const { alt, ...source } = illustrations[image];
              return (
                // eslint-disable-next-line @next/next/no-img-element -- Guide screenshots are already optimized WebP assets.
                <img
                  key={image}
                  {...source}
                  alt={alt}
                  loading="lazy"
                  decoding="async"
                  className="h-auto max-h-9 w-auto max-w-full rounded-md border border-slate-200 object-contain"
                />
              );
            })}
          </div>
        )}
      </div>
    </li>
  );
}

export default function QuickStartGuide({
  userId, forceOpen = false, compact = false, trailingAction, onRecord, onViewMeetings,
}: {
  userId: string;
  forceOpen?: boolean;
  compact?: boolean;
  trailingAction?: ReactNode;
  onRecord: () => void;
  onViewMeetings: () => void;
}) {
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const dismissalKey = `hasSeenQuickStart:${userId}`;
  const [open, setOpen] = useState(() => {
    if (compact) return forceOpen;
    try {
      return forceOpen || localStorage.getItem(dismissalKey) !== "true";
    } catch {
      return true;
    }
  });
  const [active, setActive] = useState(0);
  const topic = topics[active];
  const isMinutes = topic.id === "minutes";
  const ActionIcon = isMinutes ? List : Mic;

  const collapse = () => {
    setOpen(false);
    try {
      localStorage.setItem(dismissalKey, "true");
    } catch {
      // The guide can still be closed when browser storage is unavailable.
    }
  };

  return (
    <section aria-label="Hướng dẫn sử dụng" className={compact ? "" : "mb-4 rounded-2xl border border-primary-200 bg-primary-50/70 md:mb-6"}>
      <div className={compact ? "flex flex-wrap items-center justify-between gap-x-2" : undefined}>
        <h2>
          <button
            ref={opener}
            type="button"
            aria-labelledby={`${id}-title`}
            aria-expanded={open}
            aria-controls={`${id}-panel`}
            onClick={() => open ? collapse() : setOpen(true)}
            className={compact
              ? "inline-flex min-h-9 items-center gap-2 rounded-md px-1 text-left text-sm font-medium text-slate-600 hover:text-indigo-700"
              : "flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left transition-colors hover:bg-primary-100/60 sm:px-4"}
          >
            <span aria-hidden="true" className={compact ? "shrink-0" : "grid size-10 shrink-0 place-items-center rounded-xl bg-primary-600 text-white shadow-sm"}>
              <BookOpen className={compact ? "size-4" : "size-5"} />
            </span>
            <span className="min-w-0 flex-1">
              <span id={`${id}-title`} className={compact ? "" : "block text-sm font-bold text-slate-900 sm:text-base"}>Hướng dẫn sử dụng</span>
              {!compact && <span className="mt-0.5 block text-xs font-normal text-slate-600 sm:text-sm">Ghi âm, thu tiếng từ tab họp và tạo biên bản</span>}
            </span>
            {!compact && <span aria-hidden="true" className={cn("shrink-0 text-xs font-semibold text-primary-700 sm:text-sm", !open && "hidden sm:block")}>
              {open ? "Thu gọn" : "Xem hướng dẫn"}
            </span>}
            <ChevronDown aria-hidden="true" className={cn("shrink-0 transition-transform motion-reduce:transition-none", compact ? "size-4" : "size-5 text-primary-700", open && "rotate-180")} />
          </button>
        </h2>
        {trailingAction}
      </div>

      <div id={`${id}-panel`} hidden={!open} className={compact ? "mt-2 rounded-xl border border-slate-200 bg-white p-3 sm:p-4" : "border-t border-primary-200/70 p-3 sm:p-4"}>
        <div role="group" aria-label="Chọn nội dung hướng dẫn" className="grid grid-cols-3 gap-1.5 sm:gap-2">
          {topics.map(({ id: topicId, label, icon: Icon }, index) => (
            <button
              key={topicId}
              type="button"
              aria-pressed={active === index}
              aria-controls={`${id}-steps`}
              onClick={() => setActive(index)}
              className={cn(
                "flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-lg border px-1 py-2 text-xs font-semibold sm:flex-row sm:gap-2 sm:px-3 sm:text-sm",
                active === index
                  ? "border-primary-600 bg-primary-600 text-white"
                  : "border-primary-200 bg-white text-primary-800 hover:bg-primary-100",
              )}
            >
              <Icon aria-hidden="true" className="size-4 shrink-0" /> {label}
            </button>
          ))}
        </div>

        <ol id={`${id}-steps`} aria-label={`Các bước: ${topic.label}`} className="mt-3 grid gap-2 xl:grid-cols-3">
          {open && topic.steps.map((step, index) => <Step key={step.label} position={index + 1} step={step} />)}
        </ol>

        <div className="mt-3 flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
          <Button
            type="button"
            leftIcon={<ActionIcon aria-hidden="true" className="size-4" />}
            rightIcon={<ArrowRight aria-hidden="true" className="size-4" />}
            onClick={() => {
              opener.current?.focus();
              collapse();
              if (isMinutes) onViewMeetings();
              else onRecord();
            }}
          >
            {isMinutes ? "Xem cuộc họp của tôi" : "Mở cấu hình ghi âm"}
          </Button>
          {isMinutes && <p className="max-w-sm text-xs leading-relaxed text-slate-600">{PREMIUM_REQUIRED}</p>}
        </div>
      </div>
    </section>
  );
}
