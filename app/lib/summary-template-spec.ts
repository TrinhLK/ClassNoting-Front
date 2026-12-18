import { MAX_TEMPLATE_CHARACTERS, type MeetingTemplate } from "./templates";

export type SummarySection = { title: string; columns?: string[] };
export type SummaryTemplateSpec = { title: string; style: "formal" | "example"; sections: SummarySection[] };

export function normalizeTemplateText(value: string) {
  return value.normalize("NFC").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "");
}

function label(value: string) {
  return normalizeTemplateText(value).replace(/<[^>]*>/g, "").replace(/[*_`]/g, "").trim();
}
export function compileSummaryTemplate(template: Pick<MeetingTemplate, "structure" | "sourceMode">): SummaryTemplateSpec {
  if (typeof template.structure !== "string" || template.structure.length > MAX_TEMPLATE_CHARACTERS) {
    throw new Error("Mẫu biên bản quá dài.");
  }
  const lines = normalizeTemplateText(template.structure).split(/\r?\n/);
  const sections: SummarySection[] = [];
  let title = "Biên bản cuộc họp";
  let hasTitle = false;
  let insideCode = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (/^(?:```|~~~)/.test(line)) { insideCode = !insideCode; continue; }
    if (insideCode) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    const field = line.match(/^([\p{L}][\p{L}\p{N} ()./-]{1,79}):$/u);
    const numbered = line.match(/^(?:\d{1,2}|[IVX]{1,6})[.)]\s+([\p{L}][\p{L}\p{N} ()./-]{1,79})$/u);
    if (heading || field || numbered) {
      const name = label(heading?.[2] ?? field?.[1] ?? line);
      if (!name || name.length > 120) throw new Error("Đề mục phải dài từ 1 đến 120 ký tự.");
      if (heading?.[1] === "#" && !hasTitle && !sections.length) {
        title = name;
        hasTitle = true;
      } else sections.push({ title: name });
      if (sections.length > 24) throw new Error("Mỗi mẫu hỗ trợ tối đa 24 đề mục.");
    }
    if (line.includes("|") && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[index + 1] ?? "")) {
      const columns = line.replace(/^\||\|$/g, "").split("|").map(label);
      if (columns.length > 8 || columns.some(column => !column || column.length > 80)) throw new Error("Bảng hỗ trợ tối đa 8 cột có tên hợp lệ.");
      const section = sections.at(-1);
      if (section && !section.columns) section.columns = columns;
      else sections.push({ title: "Bảng tổng hợp", columns });
      if (sections.length > 24) throw new Error("Mỗi mẫu hỗ trợ tối đa 24 đề mục.");
    }
  }
  if (!sections.length) {
    if (!hasTitle) {
      throw new Error("Thêm đề mục bằng Markdown, ví dụ ## Nội dung.");
    }
    sections.push({ title: "Nội dung" });
  }
  return { title, sections, style: template.sourceMode === "example" ? "example" : "formal" };
}

export async function summaryTemplateVersion(template: Pick<MeetingTemplate, "structure" | "sourceMode" | "wordSource">) {
  const word = template.wordSource;
  const bytes = new TextEncoder().encode(JSON.stringify([
    template.structure, template.sourceMode ?? null, word?.path ?? null, word?.name ?? null, word?.formIndex ?? null,
  ]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}
