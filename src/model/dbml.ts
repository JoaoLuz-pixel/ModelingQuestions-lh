import { LIMITS, SourceError, type Column, type DbDiagram, type DbEnum, type Index, type Ref, type RefEnd, type RefType, type Table } from "./types.ts";

/** Relational diagrams are written in DBML, the language dbdiagram.io uses. */
type Token = { kind: "word" | "quoted" | "string" | "expr" | "color" | "punct" | "newline" | "end"; text: string; line: number; start: number; end: number };

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0, line = 1;
  const push = (kind: Token["kind"], text: string, start: number, at = line) => tokens.push({ kind, text, line: at, start, end: i });
  while (i < source.length) {
    const c = source[i]!, start = i, at = line;
    if (c === "\n") { i++; push("newline", "\n", start); line++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (source.startsWith("//", i)) { while (i < source.length && source[i] !== "\n") i++; continue; }
    if (source.startsWith("/*", i)) {
      const close = source.indexOf("*/", i + 2);
      if (close < 0) throw new SourceError(line, "This comment is not closed.");
      line += source.slice(i, close).split("\n").length - 1;
      i = close + 2;
      continue;
    }
    if (source.startsWith("'''", i)) {
      const close = source.indexOf("'''", i + 3);
      if (close < 0) throw new SourceError(line, "This text is missing its closing '''.");
      const text = source.slice(i + 3, close);
      i = close + 3;
      push("string", text.trim(), start, at);
      line += text.split("\n").length - 1;
      continue;
    }
    if (c === "'" || c === "\"" || c === "`") {
      let text = "";
      i++;
      while (i < source.length && source[i] !== c) {
        if (source[i] === "\n") throw new SourceError(at, `This text is missing its closing ${c}.`);
        if (source[i] === "\\" && i + 1 < source.length) i++;
        text += source[i++];
      }
      if (i >= source.length) throw new SourceError(at, `This text is missing its closing ${c}.`);
      i++;
      push(c === "'" ? "string" : c === "\"" ? "quoted" : "expr", text, start, at);
      continue;
    }
    const color = /^#[0-9a-fA-F]{3,8}\b/.exec(source.slice(i, i + 10));
    if (color) { i += color[0].length; push("color", color[0], start); continue; }
    const word = /^[\p{L}\p{N}_]+/u.exec(source.slice(i, i + 200));
    if (word) { i += word[0].length; push("word", word[0], start); continue; }
    if (source.startsWith("<>", i)) { i += 2; push("punct", "<>", start); continue; }
    if (/[{}[\]():.,<>\-+*/~%?]/.test(c)) { i++; push("punct", c, start); continue; }
    throw new SourceError(line, `Unexpected "${c}".`);
  }
  push("end", "", i);
  return tokens;
}

type RawRef = { from: string[]; fromCols: string[]; to: string[]; toCols: string[]; type: RefType; line: number; name?: string; settings?: string };
type Setting = { key: string; value: Token[]; line: number };

class Parser {
  readonly tokens: Token[];
  readonly source: string;
  pos = 0;
  readonly tables: (Table & { line: number })[] = [];
  readonly enums: DbEnum[] = [];
  readonly refs: RawRef[] = [];

  constructor(source: string) { this.source = source; this.tokens = tokenize(source); }

  get t(): Token { return this.tokens[this.pos]!; }
  get eol(): boolean { return this.t.kind === "newline" || this.t.kind === "end"; }
  peek(offset = 1): Token { return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!; }
  next(): Token { const t = this.t; if (t.kind !== "end") this.pos++; return t; }
  is(text: string): boolean { return this.t.kind === "punct" && this.t.text === text; }
  isWord(...words: string[]): boolean { return this.t.kind === "word" && words.includes(this.t.text.toLowerCase()); }
  skipLines(): void { while (this.t.kind === "newline") this.pos++; }
  fail(message: string, token = this.t): never { throw new SourceError(token.line, message); }
  expect(text: string, message: string): Token { if (!this.is(text)) this.fail(message); return this.next(); }
  name(what: string): string {
    if (this.t.kind !== "word" && this.t.kind !== "quoted") this.fail(`Expected ${what}${this.t.kind === "end" || this.t.kind === "newline" ? "" : `, not "${this.t.text}"`}.`);
    if (!this.t.text.trim() || this.t.text.length > LIMITS.name) this.fail(`Names need 1–${LIMITS.name} characters.`);
    return this.next().text;
  }
  /** name or schema.name; the schema stays part of the name. */
  qualified(what: string): string {
    let name = this.name(what);
    while (this.is(".")) { this.next(); name += `.${this.name(what)}`; }
    return name;
  }
  skipBlock(): void {
    const open = this.expect("{", "Expected {.");
    for (let depth = 1; depth > 0;) {
      if (this.t.kind === "end") this.fail("This block is missing its closing }.", open);
      const t = this.next();
      if (t.kind === "punct" && t.text === "{") depth++;
      if (t.kind === "punct" && t.text === "}") depth--;
    }
  }
  settings(): Setting[] {
    const open = this.expect("[", "Expected [.");
    const out: Setting[] = [];
    let current: Setting | null = null, inValue = false, depth = 0;
    for (;;) {
      if (this.t.kind === "end") this.fail("These settings are missing their closing ].", open);
      const t = this.next();
      if (t.kind === "newline") continue;
      if (t.kind === "punct" && t.text === "(") depth++;
      if (t.kind === "punct" && t.text === ")") depth--;
      if (t.kind === "punct" && t.text === "]") return out;
      if (t.kind === "punct" && t.text === "," && depth === 0) { current = null; inValue = false; continue; }
      if (!current) { current = { key: "", value: [], line: t.line }; out.push(current); }
      if (!inValue && t.kind === "punct" && t.text === ":") { inValue = true; continue; }
      if (inValue) current.value.push(t); else current.key = `${current.key} ${t.text}`.trim().toLowerCase();
    }
  }
  raw(tokens: Token[]): string { return tokens.length ? this.source.slice(tokens[0]!.start, tokens.at(-1)!.end) : ""; }

  file(): void {
    for (this.skipLines(); this.t.kind !== "end"; this.skipLines()) {
      if (this.isWord("table")) this.table();
      else if (this.isWord("ref")) this.ref();
      else if (this.isWord("enum")) this.enumeration();
      else if (this.isWord("project", "tablegroup", "tablepartial", "note")) { while (!this.is("{") && !this.eol) this.next(); if (this.is("{")) this.skipBlock(); }
      else this.fail(`Expected Table, Ref or Enum, not "${this.t.text}".`);
    }
  }

  table(): void {
    const line = this.next().line;
    const table: Table & { line: number } = { name: this.qualified("a table name"), columns: [], indexes: [], line };
    if (this.isWord("as")) { this.next(); table.alias = this.name("an alias"); }
    if (this.is("[")) for (const s of this.settings()) {
      if (s.key === "headercolor" && s.value[0]?.kind === "color") table.color = s.value[0].text;
      else if (s.key === "note" && s.value[0]) table.note = s.value[0].text;
    }
    this.skipLines();
    const open = this.expect("{", `Expected { after "Table ${table.name}".`);
    const pkGroups: string[][] = [];
    for (this.skipLines(); !this.is("}"); this.skipLines()) {
      if (this.t.kind === "end") this.fail(`Table ${table.name} is missing its closing }.`, open);
      const following = this.peek();
      if (this.isWord("note") && following.kind === "punct" && (following.text === ":" || following.text === "{")) {
        this.next();
        const block = this.next().text === "{";
        this.skipLines();
        if (this.t.kind !== "string") this.fail("Write the note in quotes: Note: 'text'.");
        table.note = this.next().text;
        if (block) { this.skipLines(); this.expect("}", "Expected } after the note."); }
      } else if (this.isWord("indexes") && following.kind === "punct" && following.text === "{") { this.next(); this.indexes(table, pkGroups); }
      else if (this.isWord("checks") && following.kind === "punct" && following.text === "{") { this.next(); this.skipBlock(); }
      else this.column(table);
    }
    this.next();
    for (const group of pkGroups) for (const name of group) {
      const column = table.columns.find(c => c.name === name);
      if (!column) throw new SourceError(line, `Table ${table.name} has no column "${name}" for its primary key.`);
      column.pk = true;
    }
    for (const index of table.indexes) for (const name of index.columns) if (!table.columns.some(c => c.name === name)) throw new SourceError(line, `Table ${table.name} has no column "${name}" for its index.`);
    if (this.tables.some(t => t.name === table.name)) throw new SourceError(line, `Table ${table.name} is defined twice.`);
    this.tables.push(table);
  }

  column(table: Table): void {
    const first = this.t;
    const column: Column = { name: this.name("a column name") };
    const type: Token[] = [];
    while (this.t.kind !== "newline" && this.t.kind !== "end" && !this.is("}") && !this.is("{")) {
      if (this.is("[")) { if (this.peek().kind === "punct" && this.peek().text === "]") { type.push(this.next(), this.next()); continue; } break; }
      type.push(this.next());
    }
    if (type.length) column.type = this.raw(type).replace(/\s+/g, " ");
    if (this.is("[")) for (const s of this.settings()) {
      switch (s.key) {
        case "pk": case "primary key": column.pk = true; break;
        case "increment": column.increment = true; break;
        case "not null": column.notNull = true; break;
        case "null": break;
        case "unique": column.unique = true; break;
        case "default": column.default = this.raw(s.value); break;
        case "note": if (s.value[0]) column.note = s.value[0].text; break;
        case "check": break;
        case "ref": this.inlineRef(table.name, column.name, s); break;
        default: throw new SourceError(s.line, `Unknown column setting "${s.key}". Use pk, not null, unique, increment, default, note or ref.`);
      }
    }
    if (this.t.kind !== "newline" && this.t.kind !== "end" && !this.is("}")) this.fail(`Unexpected "${this.t.text}" after column ${column.name}.`);
    if (table.columns.some(c => c.name === column.name)) this.fail(`Table ${table.name} has two columns called ${column.name}.`, first);
    table.columns.push(column);
    if (table.columns.length > LIMITS.members) this.fail(`Table ${table.name} has more than ${LIMITS.members} columns.`, first);
  }

  inlineRef(table: string, column: string, s: Setting): void {
    const [op, ...rest] = s.value;
    const words = rest.filter(t => t.kind === "word" || t.kind === "quoted").map(t => t.text);
    if (!op || !isRefType(op.text) || words.length < 2) throw new SourceError(s.line, `Write an inline reference as "ref: > table.column".`);
    this.refs.push({ from: [table], fromCols: [column], to: words.slice(0, -1), toCols: words.slice(-1), type: op.text, line: s.line });
  }

  indexes(table: Table, pkGroups: string[][]): void {
    const open = this.expect("{", "Expected {.");
    for (this.skipLines(); !this.is("}"); this.skipLines()) {
      if (this.t.kind === "end") this.fail("indexes is missing its closing }.", open);
      let columns: string[] = [], expression = false;
      const one = () => { if (this.t.kind === "expr") { this.next(); expression = true; } else columns.push(this.name("a column name")); };
      if (this.is("(")) {
        this.next();
        for (;;) { one(); if (this.is(",")) { this.next(); continue; } break; }
        this.expect(")", "Expected ) after the index columns.");
      } else one();
      const settings = this.is("[") ? this.settings() : [];
      if (expression) continue;
      const has = (key: string) => settings.some(s => s.key === key);
      if (has("pk")) { pkGroups.push(columns); continue; }
      const index: Index = { columns };
      if (has("unique")) index.unique = true;
      const name = settings.find(s => s.key === "name")?.value[0]?.text;
      if (name) index.name = name;
      if (index.unique && columns.length === 1 && !name) { const c = table.columns.find(x => x.name === columns[0]); if (c) { c.unique = true; continue; } }
      table.indexes.push(index);
    }
    this.next();
  }

  /** table.column, schema.table.column or table.(a, b). */
  end(): { path: string[]; columns: string[] } {
    const path = [this.name("table.column")];
    for (;;) {
      if (!this.is(".")) this.fail(`Write each side of a reference as table.column.`);
      this.next();
      if (this.is("(")) {
        this.next();
        const columns = [this.name("a column name")];
        while (this.is(",")) { this.next(); columns.push(this.name("a column name")); }
        this.expect(")", "Expected ) after the columns.");
        return { path, columns };
      }
      path.push(this.name("a column name"));
      if (!this.is(".")) return { path: path.slice(0, -1), columns: path.slice(-1) };
    }
  }
  refLine(name?: string): void {
    const line = this.t.line;
    const a = this.end();
    if (this.t.kind !== "punct" || !isRefType(this.t.text)) this.fail("Expected >, <, - or <> between the two sides of a reference.");
    const type = this.next().text as RefType;
    const b = this.end();
    let settings: string | undefined;
    if (this.is("[")) { const start = this.t.start; this.settings(); settings = this.source.slice(start + 1, this.tokens[this.pos - 1]!.start).trim(); }
    if (a.columns.length !== b.columns.length) throw new SourceError(line, "Both sides of a reference need the same number of columns.");
    this.refs.push({ from: a.path, fromCols: a.columns, to: b.path, toCols: b.columns, type, line, ...(name ? { name } : {}), ...(settings ? { settings } : {}) });
  }
  ref(): void {
    this.next();
    const name = this.t.kind === "word" || this.t.kind === "quoted" ? this.next().text : undefined;
    if (this.is(":")) { this.next(); this.refLine(name); if (this.t.kind !== "newline" && this.t.kind !== "end") this.fail(`Unexpected "${this.t.text}" after the reference.`); return; }
    this.skipLines();
    const open = this.expect("{", `Write a reference as "Ref: a.x > b.y".`);
    for (this.skipLines(); !this.is("}"); this.skipLines()) { if (this.t.kind === "end") this.fail("This Ref is missing its closing }.", open); this.refLine(name); }
    this.next();
  }

  enumeration(): void {
    const line = this.next().line;
    const e: DbEnum = { name: this.qualified("an enum name"), values: [] };
    this.skipLines();
    const open = this.expect("{", `Expected { after "Enum ${e.name}".`);
    for (this.skipLines(); !this.is("}"); this.skipLines()) {
      if (this.t.kind === "end") this.fail(`Enum ${e.name} is missing its closing }.`, open);
      e.values.push(this.name("a value"));
      if (this.is("[")) this.settings();
    }
    this.next();
    if (this.enums.some(x => x.name === e.name)) throw new SourceError(line, `Enum ${e.name} is defined twice.`);
    this.enums.push(e);
  }

  resolve(): Ref[] {
    const end = (path: string[], columns: string[], line: number): RefEnd => {
      const name = path.join(".");
      const table = this.tables.find(t => t.name === name) ?? this.tables.find(t => t.alias === name);
      if (!table) throw new SourceError(line, `There is no table "${name}".`);
      for (const c of columns) if (!table.columns.some(x => x.name === c)) throw new SourceError(line, `Table ${table.name} has no column "${c}".`);
      return { table: table.name, columns };
    };
    return this.refs.map(r => ({
      from: end(r.from, r.fromCols, r.line), to: end(r.to, r.toCols, r.line), type: r.type,
      ...(r.name ? { name: r.name } : {}), ...(r.settings ? { settings: r.settings } : {}),
    }));
  }
}

const isRefType = (text: string): text is RefType => text === ">" || text === "<" || text === "-" || text === "<>";

export function parseDbml(source: string): DbDiagram {
  const p = new Parser(source);
  p.file();
  const refs = p.resolve();
  const last = p.tokens.at(-1)!.line;
  if (p.tables.length + p.enums.length > LIMITS.entities) throw new SourceError(last, `At most ${LIMITS.entities} tables.`);
  const clash = p.enums.find(e => p.tables.some(t => t.name === e.name));
  if (clash) throw new SourceError(last, `"${clash.name}" is both a table and an enum.`);
  if (refs.length > LIMITS.relations) throw new SourceError(last, `At most ${LIMITS.relations} references.`);
  return { notation: "database", tables: p.tables.map(({ line: _line, ...t }) => t), enums: p.enums, refs };
}

/** One column as typed on the canvas: "customer_id integer [not null]". */
export function parseColumnLine(text: string): Column {
  const p = new Parser(text.replace(/\s*\n\s*/g, " "));
  const table: Table = { name: "t", columns: [], indexes: [] };
  p.column(table);
  if (p.t.kind !== "end") p.fail("Write one column: name type [settings].");
  if (p.refs.length) throw new Error("Draw the relation on the canvas, or write it in the code panel.");
  return table.columns[0]!;
}

export const quoteName = (name: string) => /^[\p{L}\p{N}_]+$/u.test(name) ? name : `"${name.replace(/[\\"]/g, "\\$&")}"`;
/** Dots separate a schema from its table, so each part is quoted alone. */
const quoteTable = (name: string) => name.split(".").map(quoteName).join(".");
const text = (s: string) => s.includes("\n") ? `'''${s}'''` : `'${s.replace(/[\\']/g, "\\$&")}'`;

/** composite: this pk is written once in the indexes block instead. */
export function formatColumn(c: Column, composite = false): string {
  const settings = [
    ...(c.pk && !composite ? ["pk"] : []), ...(c.increment ? ["increment"] : []), ...(c.notNull ? ["not null"] : []), ...(c.unique ? ["unique"] : []),
    ...(c.default !== undefined ? [`default: ${c.default}`] : []), ...(c.note !== undefined ? [`note: ${text(c.note)}`] : []),
  ];
  return `${quoteName(c.name)}${c.type ? ` ${c.type}` : ""}${settings.length ? ` [${settings.join(", ")}]` : ""}`;
}
const formatEnd = (e: RefEnd) => `${quoteTable(e.table)}.${e.columns.length === 1 ? quoteName(e.columns[0]!) : `(${e.columns.map(quoteName).join(", ")})`}`;
export const formatRef = (r: Ref) => `Ref${r.name ? ` ${quoteName(r.name)}` : ""}: ${formatEnd(r.from)} ${r.type} ${formatEnd(r.to)}${r.settings ? ` [${r.settings}]` : ""}`;

export function formatDbml(d: DbDiagram): string {
  const blocks = d.tables.map(t => {
    const pk = t.columns.filter(c => c.pk);
    const composite = pk.length > 1;
    const rows = t.columns.map(c => `  ${formatColumn(c, composite)}`);
    const indexes = [
      ...(composite ? [`    (${pk.map(c => quoteName(c.name)).join(", ")}) [pk]`] : []),
      ...t.indexes.map(i => {
        const settings = [...(i.unique ? ["unique"] : []), ...(i.name ? [`name: ${text(i.name)}`] : [])];
        return `    ${i.columns.length === 1 ? quoteName(i.columns[0]!) : `(${i.columns.map(quoteName).join(", ")})`}${settings.length ? ` [${settings.join(", ")}]` : ""}`;
      }),
    ];
    if (t.note !== undefined) rows.push("", `  Note: ${text(t.note)}`);
    if (indexes.length) rows.push("", "  indexes {", ...indexes, "  }");
    return `Table ${quoteTable(t.name)}${t.alias ? ` as ${quoteName(t.alias)}` : ""}${t.color ? ` [headercolor: ${t.color}]` : ""} {\n${rows.length ? `${rows.join("\n")}\n` : ""}}`;
  });
  for (const e of d.enums) blocks.push(`Enum ${quoteTable(e.name)} {\n${e.values.map(v => `  ${quoteName(v)}\n`).join("")}}`);
  if (d.refs.length) blocks.push(d.refs.map(formatRef).join("\n"));
  return blocks.length ? `${blocks.join("\n\n")}\n` : "";
}
