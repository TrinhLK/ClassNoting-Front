import JSZip from "jszip";

export const MAX_TEMPLATE_FILE_BYTES = 5 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 20 * 1024 * 1024;
const MAX_XML_BYTES = 4 * 1024 * 1024;
type ZipStream = {
  on(event: "data", callback: (chunk: Uint8Array) => void): ZipStream;
  on(event: "error", callback: (error: Error) => void): ZipStream;
  on(event: "end", callback: () => void): ZipStream;
  pause(): void;
  resume(): void;
};

export async function openSafeWordPackage(file: Blob) {
  if (file.size > MAX_TEMPLATE_FILE_BYTES) throw new Error("TEMPLATE_TOO_LARGE");
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const entries = Object.values(zip.files);
  if (entries.length > 2000) throw new Error("TEMPLATE_TOO_LARGE");
  if (!zip.file("word/document.xml")) throw new Error("INVALID_WORD_DOCUMENT");
  let bytes = 0;
  for (const entry of entries) {
    if (entry.dir) continue;
    const name = entry.name;
    const originalName = (entry as { unsafeOriginalName?: string }).unsafeOriginalName;
    if ((originalName && originalName !== name) || /(?:^|\/)(?:vba[^/]*|activeX|embeddings|customXml)(?:\/|$)/i.test(name)
      || /\.(?:exe|dll|bin|js|vbs|ps1|hta|html?|mht|svg)$/i.test(name)) throw new Error("UNSAFE_WORD_TEMPLATE");
    if (/\.(?:rels|xml)$/i.test(name)) {
      const text = await readXml(entry);
      validateXml(name, text);
    } else {
      await readEntry(entry);
    }
  }
  return zip;

  async function readXml(entry: JSZip.JSZipObject) {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "";
    await readEntry(entry, chunk => { text += decoder.decode(chunk, { stream: true }); });
    return text + decoder.decode();
  }

  function readEntry(entry: JSZip.JSZipObject, onChunk?: (chunk: Uint8Array) => void) {
    return new Promise<void>((resolve, reject) => {
      let length = 0;
      const stream = (entry as JSZip.JSZipObject & { internalStream(type: "uint8array"): ZipStream }).internalStream("uint8array");
      stream.on("data", (chunk: Uint8Array) => {
        length += chunk.byteLength;
        bytes += chunk.byteLength;
        if (bytes > MAX_UNPACKED_BYTES || (onChunk && length > MAX_XML_BYTES)) {
          stream.pause();
          reject(new Error("TEMPLATE_TOO_LARGE"));
          return;
        }
        try { onChunk?.(chunk); }
        catch (error) { stream.pause(); reject(error); }
      }).on("error", reject).on("end", resolve).resume();
    });
  }
}

function validateXml(name: string, text: string) {
  const unsafe = () => new Error("UNSAFE_WORD_TEMPLATE");
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw unsafe();
  const relationship = /\.rels$/i.test(name);
  if (!relationship && name !== "[Content_Types].xml"
    && !/<(?:[\w.-]+:)?(?:fldSimple|instrText|altChunk|object|subDoc)\b/i.test(text)) return;
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw unsafe();
  for (const node of Array.from(doc.getElementsByTagName("*"))) {
    if (relationship && node.localName === "Relationship") {
      const target = (node.getAttribute("Target") ?? "").trim().replace(/\\/g, "/");
      if (/^external$/i.test((node.getAttribute("TargetMode") ?? "").trim()) || /^(?:[\w+.-]+:|\/\/)/.test(target)) throw unsafe();
    }
    if (name === "[Content_Types].xml" && /macroEnabled|activeX|oleObject/i.test(node.getAttribute("ContentType") ?? "")) throw unsafe();
    if (!name.startsWith("word/")) continue;
    if (["altChunk", "object", "subDoc"].includes(node.localName)) throw unsafe();
    if (node.localName === "fldSimple" || node.localName === "instrText") {
      const instruction = node.localName === "instrText" ? node.textContent
        : Array.from(node.attributes).find(attribute => attribute.localName === "instr")?.value;
      if (!/^\s*(?:PAGE|NUMPAGES|SECTION|SECTIONPAGES)(?:\s|$)/i.test(instruction ?? "")) throw unsafe();
    }
  }
}
