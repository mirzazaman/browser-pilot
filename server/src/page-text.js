// Runs inside the page: turns the main content into light Markdown.
export function extractText({ wholePage }) {
  const root = (!wholePage && document.querySelector("main, [role=main], article")) || document.body;
  if (!root) return "";
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "IFRAME", "CANVAS"]);
  const BLOCK = /^(block|flex|grid|table|list-item|flow-root)/;
  const tidy = (s) => s.replace(/[ \t\n\r]+/g, " ");

  const inline = (node) => [...node.childNodes].map(walk).join("");
  function walk(node) {
    if (node.nodeType === Node.TEXT_NODE) return tidy(node.data);
    if (node.nodeType !== Node.ELEMENT_NODE || SKIP.has(node.tagName.toUpperCase())) return "";
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return "";
    const tag = node.tagName;
    if (tag === "BR") return "\n";
    if (tag === "IMG") return node.alt ? `[image: ${node.alt}]` : "";
    if (tag === "PRE") return `\n\n\`\`\`\n${node.innerText}\n\`\`\`\n\n`;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return "";
    if (tag === "TABLE") {
      const rows = [...node.rows].map((r) => `| ${[...r.cells].map((c) => tidy(inline(c)).trim().replaceAll("|", "\\|")).join(" | ")} |`);
      if (rows.length > 1) rows.splice(1, 0, `|${" --- |".repeat(node.rows[0].cells.length)}`);
      return `\n\n${rows.join("\n")}\n\n`;
    }
    const text = inline(node.shadowRoot ?? node);
    if (!text.trim()) return text ? " " : "";
    if (/^H[1-6]$/.test(tag)) return `\n\n${"#".repeat(+tag[1])} ${tidy(text).trim()}\n\n`;
    if (tag === "LI") return `\n- ${text.trim().replace(/\n+/g, "\n  ")}`;
    if (tag === "A" && /^https?:/.test(node.href)) return `[${tidy(text).trim()}](${node.href})`;
    return BLOCK.test(style.display) ? `\n\n${text.trim()}\n\n` : text;
  }
  return walk(root).replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+(?!-|\S)/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
