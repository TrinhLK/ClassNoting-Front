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

export type WordCleanup = { part: string; kind: string; count: number };

export async function openSafeWordPackage(file: Blob) {
  return (await cleanWordPackage(file)).zip;
}

export async function sanitizeWordFile<T extends Blob>(file: T) {
  const { zip, changes } = await cleanWordPackage(file);
  const blob = changes.length ? await zip.generateAsync({
    type: "blob", compression: "DEFLATE", mimeType: file.type,
  }) : file;
  return { blob, changes };
}

async function cleanWordPackage(file: Blob) {
  if (file.size > MAX_TEMPLATE_FILE_BYTES) throw new Error("TEMPLATE_TOO_LARGE");
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const entries = Object.values(zip.files);
  if (entries.length > 2000) throw new Error("TEMPLATE_TOO_LARGE");
  if (!zip.file("word/document.xml")) throw new Error("INVALID_WORD_DOCUMENT");
  let bytes = 0;
  const xml = new Map<string, string>();
  const removed = new Set<string>();
  const changes: WordCleanup[] = [];
  const originalXml = new WeakMap<Document, string>();
  const serializer = new XMLSerializer();
  for (const entry of entries) {
    if (entry.dir) continue;
    const name = entry.name;
    const originalName = (entry as { unsafeOriginalName?: string }).unsafeOriginalName;
    if ((originalName && originalName !== name) || /[\\\x00-\x1f]/.test(name)) throw new Error("INVALID_WORD_DOCUMENT");
    if (isActivePart(name)) {
      removed.add(name);
      if (!name.endsWith(".rels")) report(name, "Thành phần có khả năng thực thi hoặc nhúng");
      continue;
    }
    if (/\.(?:rels|xml)$/i.test(name)) {
      const source = await readXml(entry);
      if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(source)) throw new Error("UNSAFE_WORD_XML");
      xml.set(name, source);
    } else {
      await readEntry(entry);
    }
  }

  const types = xml.get("[Content_Types].xml");
  if (types) {
    const document = parseXml(types);
    for (const node of elements(document)) {
      const content = node.getAttribute("ContentType") ?? "";
      const part = (node.getAttribute("PartName") ?? "").replace(/^\//, "");
      if (part === "word/document.xml" && /macroEnabled/i.test(content)) {
        node.setAttribute("ContentType", `application/vnd.openxmlformats-officedocument.wordprocessingml.${/template/i.test(content) ? "template" : "document"}.main+xml`);
      } else if (removed.has(part) || /macroEnabled|activeX|oleObject|vbaProject/i.test(content)) {
        if (part && zip.file(part) && !removed.has(part)) {
          removed.add(part);
          report(part, "Thành phần có khả năng thực thi hoặc nhúng");
        }
        node.remove();
      } else continue;
      report("[Content_Types].xml", "Khai báo định dạng đã loại bỏ hoặc chuyển đổi");
    }
    writeXml("[Content_Types].xml", document);
  }

  for (const [name, source] of xml) {
    if (!/\.rels$/i.test(name)) continue;
    const owner = relationshipOwner(name);
    if (owner && removed.has(owner)) {
      removed.add(name);
      continue;
    }
    const document = parseXml(source);
    const ids = new Set<string>();
    const relationships = elements(document).filter(node => node.localName === "Relationship");
    for (const node of relationships) {
      const target = (node.getAttribute("Target") ?? "").trim().replace(/\\/g, "/");
      const external = /^external$/i.test((node.getAttribute("TargetMode") ?? "").trim()) || /^(?:[\w+.-]+:|\/\/)/.test(target);
      const part = external ? "" : resolvePart(owner, target);
      const active = removed.has(part) || isActivePart(part) || /\/(?:vbaProject(?:Signature)?|activeXControl(?:Binary)?|control|oleObject|package|attachedTemplate|aFChunk|subDocument)$/i.test(node.getAttribute("Type") ?? "");
      if (!external && !active) continue;
      const id = node.getAttribute("Id");
      if (id) ids.add(id);
      node.remove();
      report(name, external ? "Liên kết ngoài" : "Tham chiếu đến thành phần có khả năng thực thi hoặc nhúng");
    }
    writeXml(name, document);
    const ownerXml = xml.get(owner);
    if (ids.size && ownerXml) {
      const document = parseXml(ownerXml);
      for (const node of elements(document)) {
        if (!document.documentElement.contains(node)) continue;
        for (const attribute of Array.from(node.attributes)) {
          if (!ids.has(attribute.value) || !isRelationshipAttribute(node, attribute)) continue;
          if (node.localName === "hyperlink") node.replaceWith(...Array.from(node.childNodes));
          else if (["hlinkClick", "hlinkHover", "svgBlip"].includes(node.localName)) node.remove();
          else {
            const container = closestContent(node);
            if (container) container.remove();
            else node.removeAttributeNode(attribute);
          }
          break;
        }
      }
      writeXml(owner, document);
    }
  }

  for (const [name, source] of xml) {
    if (removed.has(name) || !name.startsWith("word/") || !/\.xml$/i.test(name)
      || !/<(?:[\w.-]+:)?(?:fldSimple|fldChar|instrText|delInstrText|altChunk|object|subDoc)\b/i.test(source)) continue;
    const document = parseXml(source);
    const nodes = elements(document);
    const fields: { instruction: string; nodes: Element[] }[] = [];
    for (const node of nodes) {
      switch (node.localName) {
        case "altChunk":
        case "object":
        case "subDoc":
          node.remove();
          report(name, "Đối tượng nhúng hoặc tài liệu liên kết");
          break;
        case "fldSimple":
          if (!isSafeField(attributeValue(node, "instr"))) {
            node.replaceWith(...Array.from(node.childNodes));
            report(name, "Trường Word chuyển thành văn bản hiển thị");
          }
          break;
        case "fldChar": {
          const type = attributeValue(node, "fldCharType");
          if (type === "begin") fields.push({ instruction: "", nodes: [node] });
          else {
            fields.at(-1)?.nodes.push(node);
            if (type === "end") {
              const field = fields.pop();
              if (field) flatten(field);
            }
          }
          break;
        }
        case "instrText":
        case "delInstrText": {
          const field = fields.at(-1);
          if (field) {
            field.instruction += node.textContent ?? "";
            field.nodes.push(node);
          } else {
            node.remove();
            report(name, "Lệnh trường Word rời");
          }
          break;
        }
      }
    }
    // Preserve truncated inert fields without instructions. Remove any orphaned active instructions.
    for (const field of fields) if (field.instruction.trim()) flatten(field);
    writeXml(name, document);

    function flatten(field: { instruction: string; nodes: Element[] }) {
      if (isSafeField(field.instruction)) return;
      field.nodes.forEach(node => node.remove());
      report(name, "Trường Word chuyển thành văn bản hiển thị");
    }
  }

  for (const name of removed) zip.remove(name);
  return { zip, changes };

  function report(part: string, kind: string) {
    const existing = changes.find(change => change.part === part && change.kind === kind);
    if (existing) existing.count++;
    else changes.push({ part, kind, count: 1 });
  }

  function writeXml(name: string, document: Document) {
    const serialized = serializer.serializeToString(document);
    if (serialized === originalXml.get(document)) return;
    xml.set(name, serialized);
    zip.file(name, serialized);
  }

  function parseXml(source: string) {
    const document = new DOMParser().parseFromString(source, "application/xml");
    if (!document.documentElement || document.getElementsByTagName("parsererror").length) throw new Error("INVALID_WORD_DOCUMENT");
    originalXml.set(document, serializer.serializeToString(document));
    return document;
  }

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

function isActivePart(name: string) {
  if (/^word\/printerSettings\/[^/]+\.bin$/i.test(name)) return false;
  return /(?:^|\/)(?:vba[^/]*|activeX|embeddings)(?:\/|$)/i.test(name)
    || /\.(?:exe|dll|bin|js|vbs|ps1|hta|html?|mht|svg)$/i.test(name);
}

function elements(document: Document) {
  return Array.from(document.getElementsByTagName("*"));
}

function relationshipOwner(name: string) {
  return name === "_rels/.rels" ? "" : name.replace(/(^|\/)_rels\/([^/]+)\.rels$/i, "$1$2");
}

function resolvePart(owner: string, target: string) {
  const directory = owner.slice(0, owner.lastIndexOf("/") + 1);
  const absolute = new URL(target, `https://word.invalid/${directory}`).pathname;
  return decodeURIComponent(absolute).slice(1);
}

function attributeValue(node: Element, name: string) {
  return Array.from(node.attributes).find(attribute => attribute.localName.split(":").at(-1) === name)?.value ?? "";
}

function isSafeField(instruction: string) {
  return /^\s*(?:PAGE|NUMPAGES|SECTION|SECTIONPAGES|REF|PAGEREF|NOTEREF|SEQ|LISTNUM|STYLEREF|TOC)(?:\s|$)/i.test(instruction);
}

function isRelationshipAttribute(node: Element, attribute: Attr) {
  if (attribute.name === "o:relid") return true;
  const prefix = attribute.name.split(":")[0];
  if (prefix === attribute.name) return false;
  let namespace = attribute.namespaceURI;
  for (let element: Element | null = node; !namespace && element; element = element.parentElement) {
    namespace = element.getAttribute(`xmlns:${prefix}`);
  }
  return /\/relationships$/.test(namespace ?? "");
}

function closestContent(node: Element) {
  for (let current: Element | null = node; current; current = current.parentElement) {
    if (["drawing", "pict", "object", "altChunk", "subDoc", "attachedTemplate", "control", "externalData", "svgBlip"].includes(current.localName)) return current;
  }
  return null;
}
