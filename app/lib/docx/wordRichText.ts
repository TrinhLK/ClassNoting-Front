/**
 * Turns the light Markdown written into a Word template paragraph (new lines, "- " bullets,
 * **bold**, *italic*, "###" headings) into real Word paragraphs and runs, so the exported file
 * reads like the summary on the web: justified text, real bullets, and paragraph spacing larger
 * than line spacing. The paragraph's own properties and run fonts from the template are kept.
 */

/** Placed by the filler where a new line starts; never left in the saved document. */
export const PARAGRAPH_MARK = "<!--cn:p-->";

const re = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const decodeXml = (text: string) =>
  text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e.startsWith("#")
      ? String.fromCodePoint(parseInt(e.slice(e[1] === "x" ? 2 : 1), e[1] === "x" ? 16 : 10))
      : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[e],
  );

// Child order of w:pPr in the WordprocessingML schema; Word rejects some out-of-order files.
const PPR_ORDER = [
  "pStyle",
  "keepNext",
  "keepLines",
  "pageBreakBefore",
  "framePr",
  "widowControl",
  "numPr",
  "suppressLineNumbers",
  "pBdr",
  "shd",
  "tabs",
  "suppressAutoHyphens",
  "kinsoku",
  "wordWrap",
  "overflowPunct",
  "topLinePunct",
  "autoSpaceDE",
  "autoSpaceDN",
  "bidi",
  "adjustRightInd",
  "snapToGrid",
  "spacing",
  "ind",
  "contextualSpacing",
  "mirrorIndents",
  "suppressOverlap",
  "jc",
  "textDirection",
  "textAlignment",
  "textboxTightWrap",
  "outlineLvl",
  "divId",
  "cnfStyle",
  "rPr",
  "sectPr",
  "pPrChange",
];
const RPR_ORDER = [
  "rStyle",
  "rFonts",
  "b",
  "bCs",
  "i",
  "iCs",
  "caps",
  "smallCaps",
  "strike",
  "dstrike",
  "outline",
  "shadow",
  "emboss",
  "imprint",
  "noProof",
  "snapToGrid",
  "vanish",
  "webHidden",
  "color",
  "spacing",
  "w",
  "kern",
  "position",
  "sz",
  "szCs",
  "highlight",
  "u",
  "effect",
  "bdr",
  "shd",
  "fitText",
  "vertAlign",
  "rtl",
  "cs",
  "em",
  "lang",
  "eastAsianLayout",
  "specVanish",
  "oMath",
];

/** Top-level child elements of an XML fragment, with their local names. */
function children(xml: string) {
  const out: { name: string; xml: string }[] = [];
  const tags = /<!--[\s\S]*?-->|<(\/?)([\w.-]+:)?([\w.-]+)(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g;
  let depth = 0,
    start = 0,
    name = "";
  for (const m of xml.matchAll(tags)) {
    if (m[0].startsWith("<!--")) continue;
    if (m[1]) {
      if (--depth === 0) out.push({ name, xml: xml.slice(start, m.index! + m[0].length) });
    } else {
      if (depth === 0) {
        start = m.index!;
        name = m[3];
      }
      if (m[4]) {
        if (depth === 0) out.push({ name, xml: m[0] });
      } else depth++;
    }
  }
  return out;
}

function setProps(inner: string, add: Record<string, string | null>, order: string[]) {
  const kept = children(inner).filter((c) => !(c.name in add));
  for (const [name, value] of Object.entries(add)) if (value) kept.push({ name, xml: value });
  const rank = (n: string) => (order.includes(n) ? order.indexOf(n) : order.length);
  return kept
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c.name) - rank(b.c.name) || a.i - b.i)
    .map(({ c }) => c.xml)
    .join("");
}

type Piece = { text: string; b: boolean; i: boolean };
/** **bold**, __bold__ and *italic* inside one line; lone asterisks stay as written. */
function inlineMarkdown(text: string): Piece[] {
  const pieces: Piece[] = [];
  const pattern =
    /\*\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*\*|\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*|__(?=\S)([\s\S]+?)(?<=\S)__|(?<![*\w])\*(?=[^\s*])([^*]+?)(?<=[^\s*])\*(?![*\w])/g;
  let at = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index! > at) pieces.push({ text: text.slice(at, m.index), b: false, i: false });
    if (m[1] !== undefined) pieces.push({ text: m[1], b: true, i: true });
    else if (m[4] !== undefined) pieces.push({ text: m[4], b: false, i: true });
    else pieces.push({ text: m[2] ?? m[3], b: true, i: false });
    at = m.index! + m[0].length;
  }
  if (at < text.length) pieces.push({ text: text.slice(at), b: false, i: false });
  // A marker left unmatched by the AI must not print as stray asterisks.
  return pieces.map((p) => ({ ...p, text: p.text.replace(/\*\*/g, "") }));
}

type Line = {
  paragraph: string;
  bullet: boolean;
  heading: boolean;
  split: boolean;
  indent: number;
  label: boolean;
  lead: boolean;
  level: number;
};

/** Stands for the bullet list's w:numId until the filler knows which id is free. */
export const BULLET_NUM_ID = "__cn_bullet_num__";
const BULLET_CHARS = ["•", "◦", "▪"];

/** Rewrite one run so Markdown emphasis becomes run properties. */
function formatRun(run: string, p: string, forceBold: boolean) {
  const open = new RegExp(`^<${re(p)}:r(?:\\s[^>]*)?>`).exec(run)![0];
  const body = run.slice(open.length, run.length - `</${p}:r>`.length);
  const parts = children(body);
  const rPr = parts.find((c) => c.name === "rPr");
  const rInner = rPr
    ? rPr.xml.replace(/^<[^>]+>/, "").replace(new RegExp(`</${re(p)}:rPr>$`), "")
    : "";
  const content = parts.filter((c) => c.name !== "rPr");
  const hasMarkup = content.some((c) => c.name === "t" && /\*|__/.test(c.xml));
  if (!hasMarkup && !forceBold) return run;
  const props = (b: boolean, i: boolean) => {
    const add: Record<string, string | null> = {};
    if (b) {
      add.b = `<${p}:b/>`;
      add.bCs = `<${p}:bCs/>`;
    }
    if (i) {
      add.i = `<${p}:i/>`;
      add.iCs = `<${p}:iCs/>`;
    }
    const inner = Object.keys(add).length ? setProps(rInner, add, RPR_ORDER) : rInner;
    return inner ? `<${p}:rPr>${inner}</${p}:rPr>` : "";
  };
  let out = "",
    pending = "";
  const flush = () => {
    if (pending) out += `<${p}:r>${props(forceBold, false)}${pending}</${p}:r>`;
    pending = "";
  };
  for (const c of content) {
    if (c.name !== "t") {
      pending += c.xml;
      continue;
    }
    const text = decodeXml(c.xml.replace(/^<[^>]+>/, "").replace(/<\/[^>]+>$/, ""));
    for (const piece of inlineMarkdown(text)) {
      if (!piece.text) continue;
      const t = `<${p}:t xml:space="preserve">${escapeXml(piece.text)}</${p}:t>`;
      if (!piece.b && !piece.i) {
        pending += t;
        continue;
      }
      flush();
      out += `<${p}:r>${props(piece.b || forceBold, piece.i)}${t}</${p}:r>`;
    }
  }
  flush();
  // Keep attributes such as w:rsidR on the first run.
  return out.replace(new RegExp(`^<${re(p)}:r>`), open);
}

const textOf = (xml: string, p: string) =>
  [...xml.matchAll(new RegExp(`<${re(p)}:t(?:\\s[^>]*)?>([\\s\\S]*?)</${re(p)}:t>`, "g"))]
    .map((m) => decodeXml(m[1]))
    .join("");

/** Remove a leading Markdown prefix ("- ", "### ") from the first text of a paragraph. */
function dropPrefix(xml: string, p: string, prefix: RegExp) {
  let done = false;
  return xml.replace(
    new RegExp(`(<${re(p)}:t(?:\\s[^>]*)?>)([\\s\\S]*?)(</${re(p)}:t>)`, "g"),
    (all, a, text, b) => {
      if (done) return all;
      const plain = decodeXml(text);
      if (!plain.trim()) return all;
      done = true;
      return a + escapeXml(plain.replace(prefix, "")) + b;
    },
  );
}

/**
 * Format one filled template paragraph. `split` paragraphs (more than one line of new content)
 * become several paragraphs; each gets justified alignment and real spacing.
 */
export function formatFilledParagraph(xml: string, p: string): string {
  const close = `</${p}:p>`;
  if (xml.endsWith("/>") || !xml.endsWith(close))
    return xml.split(PARAGRAPH_MARK).join(`<${p}:br/>`);
  const open = new RegExp(`^<${re(p)}:p(?:\\s[^>]*)?>`).exec(xml)![0];
  let body = xml.slice(open.length, xml.length - close.length);
  const pPrMatch = new RegExp(`^\\s*<${re(p)}:pPr>([\\s\\S]*?)</${re(p)}:pPr>`).exec(body);
  const pPrInner = pPrMatch ? pPrMatch[1] : "";
  if (pPrMatch) body = body.slice(pPrMatch[0].length);
  const split = body.includes(PARAGRAPH_MARK);
  // A new line inside a hyperlink or tracked change cannot be split safely; keep a line break.
  if (split && new RegExp(`<${re(p)}:(?:hyperlink|smartTag|ins|customXml)\\b`).test(body)) {
    return formatFilledParagraph(
      open + (pPrMatch?.[0] ?? "") + body.split(PARAGRAPH_MARK).join(`<${p}:br/>`) + close,
      p,
    );
  }
  // Split at each mark: close the run and paragraph, reopen both with the same properties.
  const segments: string[] = [];
  let rest = body;
  for (let at = rest.indexOf(PARAGRAPH_MARK); at >= 0; at = rest.indexOf(PARAGRAPH_MARK)) {
    const before = rest.slice(0, at);
    const runOpen = [...before.matchAll(new RegExp(`<${re(p)}:r(?:\\s[^>]*)?>`, "g"))].at(-1);
    const runClosed = runOpen ? before.indexOf(`</${p}:r>`, runOpen.index!) >= 0 : true;
    if (!runOpen || runClosed) {
      segments.push(before);
      rest = rest.slice(at + PARAGRAPH_MARK.length);
      continue;
    }
    const rPr = new RegExp(`^<${re(p)}:rPr>[\\s\\S]*?</${re(p)}:rPr>`).exec(
      before.slice(runOpen.index! + runOpen[0].length),
    );
    segments.push(before + `</${p}:r>`);
    rest = `<${p}:r>${rPr ? rPr[0] : ""}` + rest.slice(at + PARAGRAPH_MARK.length);
  }
  segments.push(rest);
  const lines: Line[] = segments.map((segment) => {
    const text = textOf(segment, p);
    let paragraph = segment,
      bullet = false,
      heading = false;
    const indent = (/^[ \t]*/.exec(text)![0].match(/\t| {1,2}/g) || []).length;
    // "- **TS. A (Phản biện):**" introduces the ideas below it.
    const label = /^\s*[-*•+]\s+\*\*[^*]+\*\*\s*$/.test(text) && /:\s*\**\s*$/.test(text);
    // "- **Ý kiến người hướng dẫn:** ..." starts a new speaker, not an idea under the last one.
    const lead = /^\s*[-*•+]\s+\*\*[^*]+:\s*\*\*\s*\S/.test(text);
    if (/^\s*[-*•+]\s+\S/.test(text) && !/^\s*\*\*/.test(text)) {
      bullet = true;
      paragraph = dropPrefix(paragraph, p, /^\s*[-*•+]\s+/);
    } else if (/^\s*#{1,6}\s+/.test(text)) {
      heading = true;
      paragraph = dropPrefix(paragraph, p, /^\s*#{1,6}\s+/);
    }
    return { paragraph, bullet, heading, split, indent, label, lead, level: 0 };
  });
  // Indentation gives nesting; ideas under a bold label line sit one level below it.
  let labelAt: { indent: number; level: number } | null = null;
  const stack: { indent: number; level: number }[] = [];
  for (const line of lines) {
    if (!line.bullet) {
      if (textOf(line.paragraph, p).trim()) {
        labelAt = null;
        stack.length = 0;
      }
      continue;
    }
    while (stack.length && stack.at(-1)!.indent > line.indent) stack.pop();
    const same = stack.at(-1)?.indent === line.indent ? stack.pop() : undefined;
    let level = same ? same.level : stack.length ? stack.at(-1)!.level + 1 : 0;
    if (labelAt && line.indent === labelAt.indent)
      level = line.label || line.lead ? labelAt.level : labelAt.level + 1;
    else if (labelAt && line.indent < labelAt.indent) labelAt = null;
    line.level = Math.min(level, 8);
    stack.push({ indent: line.indent, level: line.level });
    if (line.label) labelAt = { indent: line.indent, level: line.level };
    else if (line.lead && labelAt?.indent === line.indent) labelAt = null;
  }
  const jc = /<[\w.-]+:jc\s+[^>]*val="(\w+)"/.exec(pPrInner)?.[1];
  const flowing = !jc || ["left", "start", "both", "distribute"].includes(jc);
  const longText = textOf(body, p).length > 120;
  return lines
    .filter(
      (line, index) =>
        index === 0 ||
        textOf(line.paragraph, p).trim() ||
        /<[\w.-]+:(?:tab|drawing)\b/.test(line.paragraph),
    )
    .map((line, index) => {
      const runs = line.paragraph.replace(
        new RegExp(`<${re(p)}:r(?:\\s[^>]*)?>[\\s\\S]*?</${re(p)}:r>`, "g"),
        (run) => formatRun(run, p, line.heading),
      );
      const add: Record<string, string | null> = {};
      if (flowing && (split || longText)) add.jc = `<${p}:jc ${p}:val="both"/>`;
      if (split)
        add.spacing = `<${p}:spacing ${p}:before="0" ${p}:after="${line.bullet ? 60 : 120}" ${p}:line="276" ${p}:lineRule="auto"/>`;
      if (line.bullet) {
        // Indents come from the list level, so Tab / Shift+Tab in Word changes the level.
        add.numPr = `<${p}:numPr><${p}:ilvl ${p}:val="${line.level}"/><${p}:numId ${p}:val="${BULLET_NUM_ID}"/></${p}:numPr>`;
        add.ind = null;
      }
      const pPr = Object.keys(add).length ? setProps(pPrInner, add, PPR_ORDER) : pPrInner;
      const content = runs;
      return (
        (index === 0 ? open : `<${p}:p>`) +
        (pPr ? `<${p}:pPr>${pPr}</${p}:pPr>` : "") +
        content +
        close
      );
    })
    .join("");
}

const NUMBERING_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml";
const NUMBERING_REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering";
type Zip = {
  file(name: string): { async(type: "string"): Promise<string> } | null;
  file(name: string, data: string): unknown;
};

/**
 * Give the document a multi-level bullet list (adding numbering.xml if the template has none)
 * and point every bullet paragraph at it.
 */
export async function attachBulletList(zip: Zip, documentXml: string): Promise<string> {
  if (!documentXml.includes(BULLET_NUM_ID)) return documentXml;
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const levels = Array.from({ length: 9 }, (_, i) => {
    const left = 567 + i * 567;
    return `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${BULLET_CHARS[i % 3]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${left}" w:hanging="283"/></w:pPr><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman" w:hint="default"/><w:b w:val="0"/><w:i w:val="0"/></w:rPr></w:lvl>`;
  }).join("");
  const numbering = zip.file("word/numbering.xml");
  let xml = numbering ? await numbering.async("string") : "";
  const np = (/<([\w.-]+):numbering\b/.exec(xml)?.[1] ?? "w") as string;
  const ids = (name: string) =>
    [
      ...xml.matchAll(new RegExp(`<${re(np)}:${name}\\b[^>]*\\s${re(np)}:${name}Id="(\\d+)"`, "g")),
    ].map((m) => Number(m[1]));
  const abstractId = Math.max(0, ...ids("abstractNum").map((n) => n + 1), 9000);
  const numId = Math.max(0, ...ids("num").map((n) => n + 1), 9000);
  const abstract =
    `<w:abstractNum w:abstractNumId="${abstractId}"><w:multiLevelType w:val="hybridMultilevel"/>${levels}</w:abstractNum>`.replace(
      /(<\/?)w:|(\s)w:/g,
      (_, a, b) => (a ?? b) + np + ":",
    );
  const num = `<${np}:num ${np}:numId="${numId}"><${np}:abstractNumId ${np}:val="${abstractId}"/></${np}:num>`;
  if (!xml) {
    xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W}">${abstract}${num}</w:numbering>`;
    const relsName = "word/_rels/document.xml.rels";
    const rels = zip.file(relsName);
    let relsXml = rels
      ? await rels.async("string")
      : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    if (!relsXml.includes(NUMBERING_REL)) {
      let id = 1;
      while (relsXml.includes(`Id="rId${id}"`)) id++;
      relsXml = relsXml.replace(
        "</Relationships>",
        `<Relationship Id="rId${id}" Type="${NUMBERING_REL}" Target="numbering.xml"/></Relationships>`,
      );
      zip.file(relsName, relsXml);
    }
    const types = zip.file("[Content_Types].xml");
    if (types) {
      const typesXml = await types.async("string");
      if (!typesXml.includes("/word/numbering.xml"))
        zip.file(
          "[Content_Types].xml",
          typesXml.replace(
            "</Types>",
            `<Override PartName="/word/numbering.xml" ContentType="${NUMBERING_TYPE}"/></Types>`,
          ),
        );
    }
  } else {
    // Schema order: every abstractNum comes before the first num.
    const firstNum = new RegExp(`<${re(np)}:num[\\s>]`).exec(xml);
    const end = xml.lastIndexOf(`</${np}:numbering>`);
    if (end < 0) throw new Error("Mẫu Word có danh sách đánh số không hợp lệ.");
    xml = xml.slice(0, end) + num + xml.slice(end);
    const at = firstNum ? firstNum.index : end;
    xml = xml.slice(0, at) + abstract + xml.slice(at);
  }
  zip.file("word/numbering.xml", xml);
  return documentXml.split(BULLET_NUM_ID).join(String(numId));
}

const BULLET_LINE = /^(\s*[-*•+]\s+)(.*)$/;
// "[Hoàng Văn Trường]:", "**[Nguyễn Đức Anh] (Phản biện):**", "Hoàng Văn Trường:" at the start of a bullet.
const SPEAKER_PREFIX = /^(\*{0,2})\[?([^\[\]:\n*]{2,80}?)\]?(\*{0,2})\s*:\s*(\*{0,2})\s*/;
const hasLetter = /\p{L}/u;

/**
 * Tidy the text the AI wrote for one paragraph before it goes into Word: names are written
 * plainly, without square brackets, and a speaker named at the start of several bullets in a
 * row is named only on the first of them.
 */
export function normalizeFilledText(text: string): string {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const first = BULLET_LINE.exec(lines[i]);
    const speaker = first && SPEAKER_PREFIX.exec(first[2]);
    if (!first || !speaker || !hasLetter.test(speaker[2])) continue;
    const indent = first[1];
    const name = speaker[2].trim();
    let j = i + 1;
    for (; j < lines.length; j++) {
      const next = BULLET_LINE.exec(lines[j]);
      const same = next && next[1] === indent && SPEAKER_PREFIX.exec(next[2]);
      if (!same || same[2].trim() !== name || !next[2].slice(same[0].length).trim()) break;
      const body = next[2].slice(same[0].length);
      lines[j] = indent + body.charAt(0).toLocaleUpperCase("vi") + body.slice(1);
    }
    i = j - 1;
  }
  // "[Nguyễn Đức Anh] (Phản biện):" → "Nguyễn Đức Anh (Phản biện):". Only a name followed by ":"
  // or "(" loses its brackets, so blanks such as "Họ tên: [Họ tên]" in a template stay intact.
  return lines
    .join("\n")
    .replace(/\[([^\[\]\n\d]{2,80})\](?=\**\s*[:(])/g, (all, name: string) =>
      hasLetter.test(name) ? name : all,
    );
}
