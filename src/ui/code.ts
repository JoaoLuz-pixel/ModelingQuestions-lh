import type { Notation } from "../model/types.ts";

/** The code panel: a plain textarea over a highlighted copy of its text. */
export type CodePanel = {
  readonly root: HTMLElement;
  readonly input: HTMLTextAreaElement;
  set(text: string): void;
  setError(line: number | null): void;
  setReadOnly(readOnly: boolean): void;
  /** Host-routed editing keys. */
  key(key: string): boolean;
};
const WORDS: Record<Notation, RegExp> = {
  uml: /('[^\n]*|\/\/[^\n]*)|("[^"\n]*")|(\{(?:static|abstract)\}|\b(?:abstract|class|interface|enum|extends|implements)\b)|((?:<\||\*|\bo)?(?:--+|\.\.+)(?:\|>|\*|o\b|>)?|<-+)/g,
  database: /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('''[\s\S]*?'''|'(?:\\.|[^'\\\n])*'|"[^"\n]*"|`[^`\n]*`)|(\b(?:Table|Ref|Enum|Project|TableGroup|Note|indexes|as|pk|primary key|not null|unique|increment|default|note|ref|delete|update)\b)|(<>|[<>](?= ?[\p{L}"(])| - )/giu,
};
const CLASSES = ["", "is-comment", "is-string", "is-keyword", "is-arrow"];

export function createCodePanel(doc: Document, notation: Notation, onInput: (text: string) => void): CodePanel {
  const root = doc.createElement("div");
  root.className = "lh-model__code";
  const pre = doc.createElement("pre");
  pre.setAttribute("aria-hidden", "true");
  const input = doc.createElement("textarea");
  input.spellcheck = false;
  input.wrap = "off";
  input.autocapitalize = "off";
  input.setAttribute("autocomplete", "off");
  input.setAttribute("aria-label", notation === "uml" ? "Diagram code (PlantUML)" : "Diagram code (DBML)");
  input.placeholder = notation === "uml"
    ? "class Customer {\n  - name: String\n}\n\nCustomer \"1\" --> \"0..*\" Order"
    : "Table customers {\n  id integer [pk]\n  name varchar\n}\n\nRef: orders.customer_id > customers.id";
  root.append(pre, input);
  let error: number | null = null;

  const paint = () => {
    const spans: { text: string; cls: string }[] = [];
    let at = 0;
    const text = input.value;
    for (const m of text.matchAll(WORDS[notation])) {
      spans.push({ text: text.slice(at, m.index), cls: "" }, { text: m[0], cls: CLASSES[m.slice(1).findIndex(Boolean) + 1] ?? "" });
      at = m.index + m[0].length;
    }
    spans.push({ text: text.slice(at), cls: "" });
    const lines = [doc.createElement("div")];
    for (const s of spans) s.text.split("\n").forEach((part, i) => {
      if (i) lines.push(doc.createElement("div"));
      if (!part) return;
      const node = doc.createElement("span");
      if (s.cls) node.className = s.cls;
      node.textContent = part;
      lines.at(-1)!.append(node);
    });
    if (error !== null) lines[Math.min(error, lines.length) - 1]?.classList.add("is-error");
    pre.replaceChildren(...lines);
    scroll();
  };
  const scroll = () => { pre.scrollTop = input.scrollTop; pre.scrollLeft = input.scrollLeft; };
  input.addEventListener("scroll", scroll);
  input.addEventListener("input", () => { paint(); onInput(input.value); });
  // execCommand keeps the textarea's own undo history.
  const insert = (text: string) => {
    if (doc.execCommand("insertText", false, text)) return;
    input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
    paint();
    onInput(input.value);
  };
  // A closing brace on an empty indented line steps back to its block.
  let closing = false;
  input.addEventListener("beforeinput", event => {
    if (closing || input.readOnly || event.isComposing || event.data !== "}" || input.selectionStart !== input.selectionEnd) return;
    const before = input.value.slice(0, input.selectionStart);
    if (!/^[ ]{2,}$/.test(before.slice(before.lastIndexOf("\n") + 1))) return;
    event.preventDefault();
    closing = true;
    input.setSelectionRange(input.selectionStart - 2, input.selectionStart);
    try { insert("}"); } finally { closing = false; }
  });
  return {
    root, input,
    set(text) { if (input.value !== text) { input.value = text; } paint(); },
    setError(line) { if (line !== error) { error = line; paint(); } },
    setReadOnly(readOnly) { input.readOnly = readOnly; },
    key(key) {
      if (input.readOnly) return false;
      if (key === "Tab") { insert("  "); return true; }
      if (key === "Enter" || key === "Shift+Enter") {
        const before = input.value.slice(0, input.selectionStart);
        const line = before.slice(before.lastIndexOf("\n") + 1);
        insert(`\n${/^\s*/.exec(line)![0]}${/\{\s*$/.test(line) ? "  " : ""}`);
        return true;
      }
      return false;
    },
  };
}
