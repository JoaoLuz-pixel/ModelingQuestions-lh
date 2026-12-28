import { LIMITS, SourceError, type ClassKind, type Member, type RelationKind, type UmlClass, type UmlDiagram, type UmlRelation, type Visibility } from "./types.ts";

/** Class diagrams are written in PlantUML's class-diagram syntax (the part that carries meaning). */
const ID = String.raw`[\p{L}_][\p{L}\p{N}_]*`;
const NAME = new RegExp(`^${ID}$`, "u");
export const isClassName = (name: string) => NAME.test(name) && name.length <= LIMITS.name;

const DECLARATION = new RegExp(String.raw`^(abstract\s+class|abstract|class|interface|enum)\s+(${ID})\s*(<[^{}]*?>(?=\s*(?:$|\{|extends|implements)))?\s*(?:extends\s+(${ID}(?:\s*,\s*${ID})*))?\s*(?:implements\s+(${ID}(?:\s*,\s*${ID})*))?\s*(\{.*)?$`, "u");
const RELATION = new RegExp(String.raw`^(${ID})\s*(?:"([^"]*)")?\s*(<\||\*|(?<=[\s"])o|<)?((?:-+|\.+)(?:(?:left|right|up|down|[lrud])(?:-+|\.+))?)(\|>|\*|o(?=[\s"])|>)?\s*(?:"([^"]*)")?\s*(${ID})\s*(?::\s*(.*))?$`, "u");
const IGNORED = /^(?:@startuml|@enduml|skinparam\b|hide\b|show\b|title\b|scale\b|left to right direction|top to bottom direction|')/;

/** One attribute or method: "- name: String", "+ total(vat: double): double", "{abstract} + area()". */
export function parseMember(text: string): Member {
  const flags = new Set<string>();
  let rest = text.replace(/\{\s*(static|classifier|abstract)\s*\}/gi, (_all, flag: string) => { flags.add(flag.toLowerCase()); return " "; }).trim().replace(/;$/, "").trim();
  const member: Member = { name: "" };
  const visibility = /^[+\-#~]/.exec(rest)?.[0] as Visibility | undefined;
  if (visibility) { member.visibility = visibility; rest = rest.slice(1).trim(); }
  if (flags.has("abstract")) member.abstract = true;
  if (flags.has("static") || flags.has("classifier")) member.static = true;

  // Java modifiers: "private static String name".
  for (let m; (m = /^(private|public|protected|static|abstract|final)\s+(?=[\p{L}_])/u.exec(rest)); rest = rest.slice(m[0].length)) {
    const word = m[1]!;
    if (word === "static") member.static = true;
    else if (word === "abstract") member.abstract = true;
    else if (word !== "final") member.visibility ??= word === "private" ? "-" : word === "public" ? "+" : "#";
  }

  const open = rest.indexOf("(");
  const equals = rest.indexOf("=");
  if (open >= 0 && (equals < 0 || open < equals)) {
    const close = rest.lastIndexOf(")");
    if (close < open) throw new Error(`"${text.trim()}" is missing a closing parenthesis.`);
    member.params = rest.slice(open + 1, close).trim();
    const after = /^\s*(?::\s*(.+))?$/.exec(rest.slice(close + 1));
    if (!after) throw new Error(`Write a return type after a colon: "name(): Type".`);
    if (after[1]) member.type = after[1].trim();
    rest = rest.slice(0, open).trim();
  } else {
    if (equals >= 0) { const value = rest.slice(equals + 1).trim(); if (value) member.default = value; rest = rest.slice(0, equals).trim(); }
    const colon = rest.indexOf(":");
    if (colon >= 0) { const type = rest.slice(colon + 1).trim(); if (type) member.type = type; rest = rest.slice(0, colon).trim(); }
  }
  // Java order: "String name", "void run()".
  const java = !member.type && new RegExp(String.raw`^([\p{L}_][^\s<]*(?:<.*>)?(?:\[\])*)\s+(${ID})$`, "u").exec(rest);
  if (java) { member.type = java[1]!; rest = java[2]!; }
  if (!NAME.test(rest) || rest.length > LIMITS.name) throw new Error(`"${text.trim()}" is not an attribute ("- name: Type") or a method ("+ name(param: Type): Type").`);
  member.name = rest;
  return member;
}

export function formatMember(m: Member): string {
  return `${m.static ? "{static} " : ""}${m.abstract ? "{abstract} " : ""}${m.visibility ? `${m.visibility} ` : ""}${m.name}${m.params !== undefined ? `(${m.params})` : ""}${m.type ? `: ${m.type}` : ""}${m.default !== undefined ? ` = ${m.default}` : ""}`;
}

function parseArrow(left: string | undefined, line: string, right: string | undefined): { kind: RelationKind; flip: boolean; directed?: boolean } | null {
  const dotted = line.includes(".");
  const l = left ?? "", r = right ?? "";
  if (l === "<|" || r === "|>") {
    if (l && r) return null;
    return { kind: dotted ? "realization" : "inheritance", flip: l === "<|" }; // child → parent
  }
  const diamond = (s: string) => s === "*" || s === "o";
  if (diamond(l) || diamond(r)) {
    if (dotted || (diamond(l) && diamond(r))) return null;
    const mark = diamond(l) ? l : r;
    return { kind: mark === "*" ? "composition" : "aggregation", flip: diamond(r) }; // whole → part
  }
  if (dotted) return l && r ? null : { kind: "dependency", flip: l === "<" };
  if (l === "<" && r === ">") return { kind: "association", flip: false };
  return { kind: "association", flip: l === "<", ...(l || r ? { directed: true } : {}) };
}

export function parseRelation(text: string): UmlRelation | null {
  const m = RELATION.exec(text);
  if (!m) return null;
  const arrow = parseArrow(m[3], m[4]!, m[5]);
  if (!arrow) return null;
  const a = { name: m[1]!, mult: m[2]?.trim() }, b = { name: m[7]!, mult: m[6]?.trim() };
  const [from, to] = arrow.flip ? [b, a] : [a, b];
  const label = m[8]?.trim();
  return {
    kind: arrow.kind, from: from.name, to: to.name,
    ...(from.mult ? { fromMult: from.mult } : {}), ...(to.mult ? { toMult: to.mult } : {}),
    ...(label ? { label } : {}), ...(arrow.directed ? { directed: true } : {}),
  };
}

export function parseUml(source: string): UmlDiagram {
  const classes: UmlClass[] = [], relations: UmlRelation[] = [];
  const declared = new Set<string>();
  const get = (name: string, kind: ClassKind = "class"): UmlClass => {
    let c = classes.find(x => x.name === name);
    if (!c) { c = { name, kind, attributes: [], methods: [], literals: [] }; classes.push(c); }
    return c;
  };
  let open: UmlClass | null = null, openLine = 0, note = false, comment = false;
  const addMember = (c: UmlClass, text: string, line: number) => {
    const item = text.trim();
    if (!item || /^(?:--+|==+|\.\.+|__+)(?:.*(?:--+|==+|\.\.+|__+))?$/.test(item)) return; // PlantUML separators
    if (c.kind === "enum") for (const part of item.includes("(") || item.includes(":") ? [item] : item.split(/[,;]/)) {
      const literal = part.trim();
      if (!literal) continue;
      if (NAME.test(literal)) { c.literals.push(literal); continue; }
      try { const m = parseMember(literal); (m.params !== undefined ? c.methods : c.attributes).push(m); } catch (error) { throw new SourceError(line, (error as Error).message); }
    } else {
      try { const m = parseMember(item); (m.params !== undefined ? c.methods : c.attributes).push(m); } catch (error) { throw new SourceError(line, (error as Error).message); }
    }
    if (c.attributes.length + c.methods.length + c.literals.length > LIMITS.members) throw new SourceError(line, `${c.name} has more than ${LIMITS.members} members.`);
  };

  const lines = source.split(/\r?\n/);
  for (const [i, raw] of lines.entries()) {
    const n = i + 1;
    const text = raw.trim();
    if (comment) { if (text.endsWith("'/")) comment = false; continue; }
    if (text.startsWith("/'")) { comment = !text.endsWith("'/"); continue; }
    if (note) { if (/^end\s*note$/.test(text)) note = false; continue; }
    if (!text || text.startsWith("//") || text.startsWith("'")) continue;
    if (open) {
      if (text === "}") { open = null; continue; }
      if (text.endsWith("}") && !/\{[^{}]*\}$/.test(text)) { addMember(open, text.slice(0, -1), n); open = null; continue; }
      addMember(open, text, n);
      continue;
    }
    if (IGNORED.test(text)) continue;
    if (/^note\b/.test(text)) { note = !text.includes(":"); continue; }
    const d = DECLARATION.exec(text);
    if (d) {
      const [, word, name, generics, parents, interfaces, body] = d;
      const kind: ClassKind = word!.startsWith("abstract") ? "abstract" : word as ClassKind;
      if (declared.has(name!)) throw new SourceError(n, `${name} is declared twice.`);
      if (name!.length > LIMITS.name) throw new SourceError(n, `Names can have at most ${LIMITS.name} characters.`);
      declared.add(name!);
      const c = get(name!);
      c.kind = kind;
      if (generics) c.generics = generics.slice(1, -1).trim();
      for (const parent of parents?.split(",") ?? []) relations.push({ kind: "inheritance", from: c.name, to: get(parent.trim()).name });
      for (const parent of interfaces?.split(",") ?? []) relations.push({ kind: "realization", from: c.name, to: get(parent.trim(), "interface").name });
      if (body) {
        const inside = body.slice(1).trim();
        if (inside.endsWith("}")) { for (const part of inside.slice(0, -1).split(";")) addMember(c, part, n); }
        else { open = c; openLine = n; if (inside) addMember(c, inside, n); }
      }
      continue;
    }
    const relation = parseRelation(text);
    if (relation) {
      get(relation.from); get(relation.to);
      relations.push(relation);
      continue;
    }
    // "Name : member" adds one member from outside the class.
    const outside = new RegExp(String.raw`^(${ID})\s*:\s*(.+)$`, "u").exec(text);
    if (outside) { addMember(get(outside[1]!), outside[2]!, n); continue; }
    throw new SourceError(n, `"${text.length > 60 ? `${text.slice(0, 60)}…` : text}" is not a class ("class Name { … }") or a relation ("A "1" --> "0..*" B : label").`);
  }
  if (open) throw new SourceError(openLine, `${open.name} is missing its closing }.`);
  if (classes.length > LIMITS.entities) throw new SourceError(lines.length, `At most ${LIMITS.entities} classes.`);
  if (relations.length > LIMITS.relations) throw new SourceError(lines.length, `At most ${LIMITS.relations} relations.`);
  return { notation: "uml", classes, relations };
}

const ARROWS: Record<RelationKind, string> = { association: "--", aggregation: "o--", composition: "*--", inheritance: "--|>", realization: "..|>", dependency: "..>" };

export function formatRelation(r: UmlRelation): string {
  const q = (s?: string) => s ? ` "${s.replace(/"/g, "'")}"` : "";
  const arrow = r.kind === "association" && r.directed ? "-->" : ARROWS[r.kind];
  return `${r.from}${q(r.fromMult)} ${arrow}${q(r.toMult)} ${r.to}${r.label ? ` : ${r.label}` : ""}`;
}

export function formatUml(d: UmlDiagram): string {
  const blocks = d.classes.map(c => {
    const head = `${c.kind === "abstract" ? "abstract class" : c.kind} ${c.name}${c.generics ? `<${c.generics}>` : ""}`;
    const rows = [...c.literals, ...c.attributes.map(formatMember), ...c.methods.map(formatMember)];
    return rows.length ? `${head} {\n${rows.map(r => `  ${r}`).join("\n")}\n}` : head;
  });
  if (d.relations.length) blocks.push(d.relations.map(formatRelation).join("\n"));
  return blocks.length ? `${blocks.join("\n\n")}\n` : "";
}
