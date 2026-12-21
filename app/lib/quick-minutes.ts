import type { SummaryTemplateSpec } from "./summary-template-spec";

export type Evidence = { at: number; speaker: string; text: string };

// Only assign a specific section on positive evidence. Unmatched material
// belongs in a neutral timeline, never in e.g. a vote or a resolution.
const cues = [
  [/quyết định|đã chốt|thông qua|được chọn|nghị quyết|decision/, /thống nhất|đã chốt|đã quyết định|đã thông qua|nhất trí|đã chọn|agreed|decided/],
  [/rủi ro|vướng mắc|chưa giải quyết|khó khăn|blocker|risk/, /rủi ro|vướng mắc|chưa giải quyết|khó khăn|gặp lỗi|bị chặn|blocker|risk/],
  [/nhiệm vụ|phân công|kế hoạch|next steps|hôm nay|action|công việc|việc cần làm/, /giao cho|phân công|phụ trách|chịu trách nhiệm|sẽ |cần hoàn thành|deadline|will /],
  [/hôm qua|đã làm|tiến độ/, /hôm qua|đã hoàn thành|đã làm|đã xong|yesterday/],
  [/ý tưởng|đề xuất|ideas/, /ý tưởng|đề xuất|kiến nghị|gợi ý|nên thử|suggest/],
  [/mục tiêu|tổng quan|mục đích|objective/, /mục tiêu|mục đích|nhằm |đề tài|objective/],
] as const;
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const common = new Set(words("và là của có các những một thì cái cho với này được trong chúng mình cũng về như để nội dung thông tin"));
const terms = (text: string) => words(text).filter(w => w.length > 1 && !common.has(w));

export function selectMinutes(spec: SummaryTemplateSpec, evidence: Evidence[]) {
  const sections = spec.sections.map(({ title }) => {
    const name = title.toLowerCase();
    return { cue: cues.find(([pattern]) => pattern.test(name))?.[1], keywords: terms(name) };
  });
  const neutral = spec.sections.findIndex(s => /chủ đề|^([\d. ]+)?(nội dung|thảo luận|tóm tắt|ghi chú|diễn biến)/iu.test(s.title));
  const seen = new Set<string>();
  const ranked = evidence.flatMap((source, position) => {
    const text = source.text.toLowerCase();
    if (seen.has(text)) return [];
    seen.add(text);
    const tokens = new Set(terms(text));
    const uncertain = /chưa (?:được )?|không (?:được )?|đề xuất|nếu |\?/u.test(text);
    let section = neutral;
    let relevance = 0;
    for (const [index, { cue, keywords }] of sections.entries()) {
      const score = cue ? (cue.test(text) && !(cue === cues[0][1] && uncertain) ? 5 : 0)
        : keywords.reduce((sum, word) => sum + Number(tokens.has(word)), 0) >= Math.min(2, keywords.length) && keywords.length ? 3 : 0;
      if (score > relevance) { section = index; relevance = score; }
    }
    const score = relevance + Math.min(tokens.size, 15) / 5 + Number(/\d/.test(text));
    return [{ source, position, section, score, relevance }];
  });
  const best = ranked.sort((a, b) => b.score - a.score || a.position - b.position);
  const selected = new Set<typeof best[number]>();
  const covered = new Set<number>();
  // Preserve rare template matches even when most of the meeting concerns one topic.
  for (const item of best) {
    if (item.relevance && !covered.has(item.section)) {
      covered.add(item.section);
      selected.add(item);
    }
  }
  const windows = new Set<number>();
  for (const item of best) {
    const window = Math.floor(item.position * 10 / evidence.length);
    if (!windows.has(window) && item.score > 0) {
      windows.add(window);
      selected.add(item);
    }
  }
  for (const item of best) {
    if (selected.size >= 16 || (selected.size && item.score < 2)) break;
    selected.add(item);
  }
  return [...selected].sort((a, b) => a.position - b.position);
}
