"use client";

import { Bot, CloudDownload, Mic, Upload } from "lucide-react";
import Button from "../ui/Button";

interface HeaderProps {
  currentTab: "all" | "trash";
  onLive: () => void;
  onUpload: () => void;
  onOpenDrive: () => void;
  onOpenBot: () => void;
}

export default function Header({ currentTab, onLive, onUpload, onOpenDrive, onOpenBot }: HeaderProps) {
  return (
    <header className="shrink-0 border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 md:py-4">
        <h1 className="text-lg font-bold text-slate-900 sm:text-2xl">
          {currentTab === "all" ? "Cuộc họp" : "Thùng rác"}
        </h1>
        {currentTab === "all" && (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
            <Button variant="primary" size="sm" className="min-h-9" onClick={onLive} leftIcon={<Mic className="size-4" />}>Ghi âm mới</Button>
            <Button variant="outline" size="sm" className="min-h-9" onClick={onUpload} leftIcon={<Upload className="size-4" />}>Tải file lên</Button>
            <Button variant="ghost" size="sm" className="min-h-9" onClick={onOpenBot} leftIcon={<Bot className="size-4" />}>Ghi chú</Button>
            <Button variant="ghost" size="sm" className="min-h-9" onClick={onOpenDrive} leftIcon={<CloudDownload className="size-4" />}>Google Drive</Button>
          </div>
        )}
      </div>
    </header>
  );
}
