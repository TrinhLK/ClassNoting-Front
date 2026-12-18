const tags = new Set(["p", "br", "div", "span", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "b", "em", "i",
  "u", "s", "ul", "ol", "li", "blockquote", "hr", "code", "pre", "table", "caption", "thead", "tbody", "tfoot",
  "tr", "th", "td", "mark", "sup", "sub", "section"]);
const attributes = ["colspan", "rowspan", "data-match-index"];
const htmlNamespace = "http://www.w3.org/1999/xhtml";

export function sanitizeHtml(html: string): string {
  if (typeof document === "undefined") return "";
  // Template contents stay inert. Copy only nodes and attributes the report renderer needs.
  const input = document.createElement("template");
  input.innerHTML = html;
  const output = document.createElement("div");
  for (const node of Array.from(input.content.childNodes)) copy(node, output, 0);
  return output.innerHTML;
}

function copy(node: Node, parent: HTMLElement, depth: number) {
  if (depth > 80) return;
  if (node.nodeType === 3) {
    parent.append(document.createTextNode(node.nodeValue ?? ""));
    return;
  }
  if (node.nodeType !== 1) return;
  const element = node as Element;
  if (element.namespaceURI !== htmlNamespace) return;
  if (element.localName === "a") {
    for (const child of Array.from(element.childNodes)) copy(child, parent, depth + 1);
    return;
  }
  if (!tags.has(element.localName)) return;
  const safe = document.createElement(element.localName);
  for (const name of attributes) {
    const value = element.getAttribute(name);
    if (value !== null && /^\d{1,5}$/.test(value)) safe.setAttribute(name, value);
  }
  for (const child of Array.from(element.childNodes)) copy(child, safe, depth + 1);
  parent.append(safe);
}
