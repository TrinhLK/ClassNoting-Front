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

type Line = { paragraph: string; bullet: boolean; heading: boolean; split: boolean };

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
    if (/^\s*[-*•+]\s+\S/.test(text) && !/^\s*\*\*/.test(text)) {
      bullet = true;
      paragraph = dropPrefix(paragraph, p, /^\s*[-*•+]\s+/);
    } else if (/^\s*#{1,6}\s+/.test(text)) {
      heading = true;
      paragraph = dropPrefix(paragraph, p, /^\s*#{1,6}\s+/);
    }
    return { paragraph, bullet, heading, split };
  });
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
      if (line.bullet) add.ind = `<${p}:ind ${p}:left="567" ${p}:hanging="283"/>`;
      const pPr = Object.keys(add).length ? setProps(pPrInner, add, PPR_ORDER) : pPrInner;
      let content = runs;
      if (line.bullet) {
        const rPr =
          new RegExp(`<${re(p)}:r(?:\\s[^>]*)?>(<${re(p)}:rPr>[\\s\\S]*?</${re(p)}:rPr>)?`).exec(
            runs,
          )?.[1] ?? "";
        const plain = rPr.replace(new RegExp(`<${re(p)}:(?:b|bCs|i|iCs)(?:\\s[^>]*)?/>`, "g"), "");
        content = `<${p}:r>${plain}<${p}:t>•</${p}:t><${p}:tab/></${p}:r>` + runs;
      }
      return (
        (index === 0 ? open : `<${p}:p>`) +
        (pPr ? `<${p}:pPr>${pPr}</${p}:pPr>` : "") +
        content +
        close
      );
    })
    .join("");
}
