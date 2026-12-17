"use client";
import { useCallback, useRef } from "react";
import { saveAs } from "file-saver";
import { Meeting } from "../lib/db";
import { escapeHtml, summaryToHtml } from "../lib/docx/pdfRenderer";
import { formatTime, formatDate } from "../lib/format";
import { stripLeadingCommas, normalizeMinuteMarkdown, stripEvidenceReferences, stripTimestamps } from "../lib/text";

export function useExport(
  meeting: Meeting,
  toast: {
    success: (m: string) => unknown;
    error: (m: string) => unknown;
    loading: (m: string) => unknown;
    dismiss: (id: string) => unknown;
  },
  audioSrc = "",
  loadFullMeeting?: (meeting: Meeting) => Promise<Meeting>,
) {
  const wordExport = useRef<{key: string; result: Promise<Blob>} | null>(null);
  const exportParticipants = useCallback(async () => {
    const toastId=toast.loading("Đang xuất báo cáo người tham gia...") as string;
    try {
      const [{ participantXlsx }, full] = await Promise.all([
        import('../lib/reports/participant-xlsx'), loadFullMeeting ? loadFullMeeting(meeting) : meeting,
      ]);
      const blob=await participantXlsx(full);
      saveAs(blob,`${meeting.title.replace(/[<>:"/\\|?*]/g,'_')}_nguoi-tham-gia.xlsx`);
      toast.success('Đã xuất báo cáo người tham gia (.xlsx)');
    } catch {toast.error('Không thể xuất báo cáo người tham gia');}
    finally {toast.dismiss(toastId);}
  }, [meeting, toast, loadFullMeeting]);

  const exportTxt = useCallback(async () => {
    try {
      const full = loadFullMeeting ? await loadFullMeeting(meeting) : meeting;
      const lines = full.segments.map((s) => `[${formatTime(s.start)}] ${s.text}`);
      if (full.chatMessages && full.chatMessages.length > 0) {
        lines.push("", "--- CHAT CUỘC HỌP ---");
        for (const m of full.chatMessages) {
          const t = new Date(m.timestamp).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
          lines.push(`[Chat ${t}] ${m.sender}: ${m.text}`);
        }
      }
      const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
      saveAs(blob, `${meeting.title}.txt`);
      toast.success("Đã xuất file .txt");
    } catch {
      toast.error("Lỗi khi xuất file");
    }
  }, [meeting, toast, loadFullMeeting]);

  const exportDocx = useCallback(async () => {
    let toastId = toast.loading(meeting.summaryWordTemplate ? "Đang chuẩn bị xuất Word theo mẫu gốc..." : "Đang xuất Word...") as string;
    try {
      if (meeting.summaryWordTemplate) {
        const { exportWordTemplate } = await import("../lib/docx/exportWordTemplate");
        const key = JSON.stringify([meeting.userId, meeting.id, meeting.summary, meeting.summaryWordTemplate]);
        if (wordExport.current?.key !== key) wordExport.current = { key, result: exportWordTemplate(meeting,message=>{
          toast.dismiss(toastId);toastId=toast.loading(message) as string;
        }) };
        let blob: Blob;
        try { blob = await wordExport.current.result; }
        catch (error) { wordExport.current = null; throw error; }
        saveAs(blob, `${meeting.title.replace(/[<>:"/\\|?*]/g, "_")}.docx`);
        toast.success("Đã xuất Word theo định dạng mẫu gốc");
        return;
      }
      const { buildSummaryDocx, parseSummaryToDocx } = await import("../lib/docx/parser");
      const cleanSummary = normalizeMinuteMarkdown(stripLeadingCommas(stripTimestamps(stripEvidenceReferences(meeting.summary || ""))));
      const nodes = parseSummaryToDocx(cleanSummary);
      const blob = await buildSummaryDocx(
        meeting.title,
        `Ngày: ${formatDate(meeting.createdAt)} | Thời lượng: ${formatTime(meeting.duration)}`,
        nodes
      );
      saveAs(blob, `${meeting.title}.docx`);
      toast.success("Đã xuất file .docx");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Lỗi khi xuất file .docx");
    } finally { toast.dismiss(toastId); }
  }, [meeting, toast]);

  const exportPdf = useCallback(async () => {
    let overlay: HTMLDivElement | null = null;
    try {
      if (!meeting.summary?.trim()) {
        toast.error("Chưa có biên bản để xuất PDF");
        return;
      }
      const html2pdf = (await import("html2pdf.js")).default;
      const cleanSummary = normalizeMinuteMarkdown(stripLeadingCommas(stripTimestamps(stripEvidenceReferences(meeting.summary))));

      overlay = document.createElement("div");
      overlay.id = "meeting-summary-pdf-export";
      overlay.style.cssText =
        "position:fixed;inset:0;background:#e2e8f0;z-index:99999;overflow:auto;display:flex;justify-content:center;padding:24px;";
      overlay.innerHTML = `
        <div id="meeting-summary-pdf-content" style="width:794px;background:#ffffff;padding:40px 52px;box-sizing:border-box;font-family:'Times New Roman',serif;line-height:1.4;color:#111827;font-size:13px;">
          <h1 style="font-size:20px;font-weight:700;text-align:center;color:#111827;padding:0;margin:0 0 4px;">${escapeHtml(meeting.title)}</h1>
          <p style="text-align:center;color:#374151;font-size:12px;margin:0 0 22px;">Ngày: ${formatDate(meeting.createdAt)} | Thời lượng: ${formatTime(meeting.duration)}</p>
          <div>${summaryToHtml(cleanSummary)}</div>
        </div>
      `;
      document.body.appendChild(overlay);

      const content = document.getElementById("meeting-summary-pdf-content") as HTMLDivElement;

      await html2pdf()
        .set({
          margin: [12, 10, 12, 10],
          filename: `${meeting.title}.pdf`,
          image: { type: "jpeg", quality: 0.95 },
          html2canvas: { scale: 2, useCORS: true },
          jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
        })
        .from(content)
        .save();
      toast.success("Đã xuất file .pdf");
    } catch {
      toast.error("Lỗi khi xuất file .pdf");
    } finally {
      if (overlay && overlay.parentNode) {
        overlay.parentNode.removeChild(overlay);
      }
    }
  }, [meeting, toast]);

  const downloadAudio = useCallback(async () => {
    const source = audioSrc || meeting.audioUrl;
    if (!source) {
      toast.error("Không có file âm thanh");
      return;
    }
    const toastId = toast.loading("Đang tải audio...") as string;
    try {
      const downloadUrl = source.startsWith("blob:")
        ? source
        : `/api/proxy-file?url=${encodeURIComponent(source)}`;
      const response = await fetch(downloadUrl);
      if (!response.ok) throw new Error(`Audio fetch failed: ${response.statusText}`);
      const blob = await response.blob();
      if (blob.size === 0) throw new Error("Audio file is empty");

      toast.dismiss(toastId);
      const convertToastId = toast.loading("Đang chuyển đổi sang MP3...") as string;
      try {
        const { convertToMp3 } = await import("../lib/converter");
        const mp3File = await convertToMp3(new File([blob], "audio.webm", { type: blob.type || "audio/webm" }));
        saveAs(mp3File, `${meeting.title}.mp3`);
        toast.success("Đã tải audio MP3");
      } catch {
        // Keep the original bytes if the browser's MP3 encoder cannot run.
        const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
        const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
        const extension = bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3 ? "webm"
          : ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE" ? "wav"
          : ascii(0, 4) === "OggS" ? "ogg"
          : ascii(4, 8) === "ftyp" ? "m4a"
          : ascii(0, 3) === "ID3" || blob.type === "audio/mpeg" ? "mp3" : "audio";
        saveAs(blob, `${meeting.title.replace(/[<>:"/\\|?*]/g, "_")}.${extension}`);
        toast.success("Không chuyển được sang MP3; đã tải audio gốc.");
      } finally {
        toast.dismiss(convertToastId);
      }
    } catch {
      toast.dismiss(toastId);
      toast.error("Lỗi khi tải audio");
    }
  }, [audioSrc, meeting, toast]);

  return { exportParticipants, exportTxt, exportDocx, exportPdf, downloadAudio };
}
