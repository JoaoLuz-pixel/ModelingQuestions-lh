import type { Payload } from "./contract.ts";
import { parseSource, readAnswerValue } from "./model/diagram.ts";
import { matchNames, multiplicity, sameType } from "./model/names.ts";
import { formatMember } from "./model/uml.ts";
import type { DbDiagram, Diagram, Member, Ref, Table, UmlDiagram, UmlRelation } from "./model/types.ts";

/**
 * What the check reports. It compares the learner's diagram with the
 * reference on what the reference states, and only that: an attribute without
 * a type there has no type to get wrong. These are observations: a different
 * design can still be a good one, which is for the teacher to judge.
 */
export type CheckResult = {
  status: "matches" | "differs" | "error";
  passed: number;
  total: number;
  /** Per aspect, [passed, total]: "Classes": [3, 4]. */
  aspects: Record<string, [number, number]>;
  /** What the reference has and the answer does not, or has differently. */
  differences: string[];
  /** What the answer has and the reference does not; not counted as wrong. */
  extra: string[];
  /** Problems in the diagram itself, whatever the reference says. */
  warnings: string[];
  message?: string;
};
const MAX_LISTED = 60;

class Report {
  readonly aspects: Record<string, [number, number]> = {};
  readonly differences: string[] = [];
  readonly extra: string[] = [];
  /** Count one check; the message explains a failure. */
  check(aspect: string, ok: boolean, message?: string): boolean {
    const a = this.aspects[aspect] ??= [0, 0];
    a[1]++;
    if (ok) a[0]++; else if (message) this.differences.push(message);
    return ok;
  }
}

/** Alternatives the teacher accepts for "Order" or "Order.total". */
type Accept = (path: string) => readonly string[];
const acceptFrom = (payload: Payload): Accept => path => payload.aliases?.find(a => a.name === path)?.accept ?? [];

export function gradeModel(payload: Payload, answer: unknown): CheckResult {
  let given: Diagram;
  try { given = parseSource(payload.notation, readAnswerValue(answer).source); }
  catch (error) { return { status: "error", passed: 0, total: 0, aspects: {}, differences: [], extra: [], warnings: [], message: (error as Error).message }; }
  const reference = parseSource(payload.notation, payload.reference);
  const report = new Report();
  const accept = acceptFrom(payload);
  if (reference.notation === "uml") compareUml(reference, given as UmlDiagram, accept, report);
  else compareDatabase(reference, given as DbDiagram, accept, report);
  const counts = Object.values(report.aspects);
  const passed = counts.reduce((s, c) => s + c[0], 0), total = counts.reduce((s, c) => s + c[1], 0);
  return {
    status: passed === total ? "matches" : "differs", passed, total, aspects: report.aspects,
    differences: cap(report.differences), extra: cap(report.extra), warnings: cap(lint(given)),
  };
}
const cap = (list: string[]) => list.length > MAX_LISTED ? [...list.slice(0, MAX_LISTED), `…and ${list.length - MAX_LISTED} more.`] : list;

// ---- UML ----------------------------------------------------------------------
const VISIBILITY = { "+": "public", "-": "private", "#": "protected", "~": "package" } as const;
const KIND_LABEL = { class: "a class", abstract: "an abstract class", interface: "an interface", enum: "an enum" } as const;

export function describeRelation(r: UmlRelation): string {
  switch (r.kind) {
    case "inheritance": return `${r.from} extends ${r.to}`;
    case "realization": return `${r.from} implements ${r.to}`;
    case "dependency": return `${r.from} depends on ${r.to}`;
    case "composition": return `composition ${r.from} ◆– ${r.to}`;
    case "aggregation": return `aggregation ${r.from} ◇– ${r.to}`;
    default: return `association ${r.from} ${r.directed ? "→" : "–"} ${r.to}`;
  }
}

function compareUml(ref: UmlDiagram, given: UmlDiagram, accept: Accept, report: Report): void {
  const pairs = matchNames(ref.classes.map(c => c.name), given.classes.map(c => c.name), accept);
  for (const c of ref.classes) {
    const mine = given.classes.find(x => x.name === pairs.get(c.name));
    report.check("Classes", !!mine, `Missing ${c.kind === "abstract" ? "abstract class" : c.kind} ${c.name}.`);
    if (!mine) {
      for (let i = 0; i < c.attributes.length + c.literals.length; i++) report.check("Attributes", false);
      for (let i = 0; i < c.methods.length; i++) report.check("Methods", false);
      continue;
    }
    if (c.kind !== "class" || mine.kind !== "class") report.check("Class kinds", mine.kind === c.kind, `${mine.name} is ${KIND_LABEL[mine.kind]}; the reference has ${KIND_LABEL[c.kind]}.`);
    compareMembers("Attributes", "attribute", c.name, mine.name, c.attributes, mine.attributes, accept, report);
    compareMembers("Methods", "method", c.name, mine.name, c.methods, mine.methods, accept, report);
    const literals = matchNames(c.literals, mine.literals, name => accept(`${c.name}.${name}`));
    for (const l of c.literals) report.check("Attributes", literals.has(l), `Enum ${mine.name} is missing the value ${l}.`);
    for (const l of mine.literals) if (![...literals.values()].includes(l)) report.extra.push(`value ${mine.name}.${l}`);
  }
  for (const c of given.classes) if (![...pairs.values()].includes(c.name)) report.extra.push(`${c.kind === "abstract" ? "abstract class" : c.kind} ${c.name}`);

  const left = [...given.relations];
  // The most specific pairing first, so two relations between the same classes don't swap.
  const wanted = ref.relations.map(r => ({ r, from: pairs.get(r.from), to: pairs.get(r.to), mine: undefined as { r: UmlRelation; reversed: boolean } | undefined }));
  const symmetric = (r: UmlRelation) => r.kind === "association" && !r.directed;
  for (const minimum of [3, 2, 1, 0]) for (const w of wanted) {
    if (w.mine || !w.from || !w.to) continue;
    for (const [i, r] of left.entries()) {
      const straight = r.from === w.from && r.to === w.to, reversed = r.from === w.to && r.to === w.from;
      if (!straight && !reversed) continue;
      const free = symmetric(w.r) && r.kind === "association";
      const turned = !straight;
      const ends = turned ? [r.toMult, r.fromMult] : [r.fromMult, r.toMult];
      const fits = [[w.r.fromMult, ends[0]], [w.r.toMult, ends[1]]].every(([a, b]) => !a || multiplicity(a) === multiplicity(b));
      const score = r.kind === w.r.kind ? (!turned || free ? 2 : 1) + (fits ? 1 : 0) : 0;
      if (score < minimum) continue;
      w.mine = { r, reversed: turned };
      left.splice(i, 1);
      break;
    }
  }
  for (const { r, mine } of wanted) {
    if (!report.check("Relations", !!mine, `Missing relation: ${describeRelation(r)}.`)) {
      for (const m of [r.fromMult, r.toMult]) if (multiplicity(m)) report.check("Multiplicities", false);
      continue;
    }
    const g = mine!.r;
    if (!report.check("Relation types", g.kind === r.kind, `${describeRelation(g)}: the reference has ${describeRelation(r)}.`)) { /* the ends can still be compared */ }
    else if (!symmetric(r)) report.check("Relation types", !mine!.reversed && (r.kind !== "association" || g.directed === true),
      mine!.reversed ? `${describeRelation(g)} points the other way: the reference has ${describeRelation(r)}.` : `${describeRelation(g)} has no direction: the reference has ${describeRelation(r)}.`);
    const ends = mine!.reversed ? [g.toMult, g.fromMult] : [g.fromMult, g.toMult];
    for (const [want, got, side] of [[r.fromMult, ends[0], r.from], [r.toMult, ends[1], r.to]] as const) {
      const w = multiplicity(want);
      if (w) report.check("Multiplicities", multiplicity(got) === w, `${describeRelation(g)}: the multiplicity at ${pairs.get(side)} is ${got ? `"${got}"` : "missing"}; the reference has "${want}".`);
    }
  }
  for (const r of left) report.extra.push(describeRelation(r));
}

const arity = (m: Member) => m.params?.trim() ? splitParams(m.params).length : 0;
/** Commas inside generics don't separate parameters. */
function splitParams(params: string): string[] {
  const out = [""];
  let depth = 0;
  for (const c of params) { if (c === "<" || c === "(") depth++; if (c === ">" || c === ")") depth--; if (c === "," && depth === 0) out.push(""); else out[out.length - 1] += c; }
  return out;
}

function compareMembers(aspect: string, what: string, refClass: string, myClass: string, wanted: Member[], given: Member[], accept: Accept, report: Report): void {
  // Overloads share a name: pair them by name and number of parameters first.
  const left = [...given], pairs = new Map<Member, Member>();
  for (const exact of [true, false]) for (const m of wanted) {
    if (pairs.has(m)) continue;
    const pool = exact ? left.filter(g => arity(g) === arity(m)) : left;
    const name = matchNames([m.name], pool.map(g => g.name), n => accept(`${refClass}.${n}`)).get(m.name);
    const found = pool.find(g => g.name === name);
    if (found) { pairs.set(m, found); left.splice(left.indexOf(found), 1); }
  }
  for (const m of wanted) {
    const g = pairs.get(m);
    if (!report.check(aspect, !!g, `${myClass} is missing the ${what} ${formatMember(m)}.`)) continue;
    const at = `${myClass}.${g!.name}`;
    if (m.type) report.check("Types", !!g!.type && sameType(m.type, g!.type), `${at} ${g!.type ? `has type ${g!.type}` : "has no type"}; the reference has ${m.type}.`);
    if (m.visibility) report.check("Visibility", g!.visibility === m.visibility, `${at} is ${g!.visibility ? VISIBILITY[g!.visibility] : "without visibility"}; the reference has ${VISIBILITY[m.visibility]}.`);
    if (m.params?.trim()) report.check("Methods", arity(g!) === arity(m), `${at}(${g!.params}) takes ${arity(g!)} parameter${arity(g!) === 1 ? "" : "s"}; the reference has ${m.name}(${m.params}).`);
    if (m.static) report.check("Modifiers", !!g!.static, `${at} should be static.`);
    if (m.abstract) report.check("Modifiers", !!g!.abstract, `${at} should be abstract.`);
  }
  for (const g of left) report.extra.push(`${what} ${myClass}.${formatMember(g)}`);
}

// ---- databases --------------------------------------------------------------------
export const describeRef = (r: Ref) => `${end(r.from)} ${r.type} ${end(r.to)}`;
const end = (e: Ref["from"]) => `${e.table}.${e.columns.length === 1 ? e.columns[0] : `(${e.columns.join(", ")})`}`;
const flipped = (r: Ref): Ref => ({ ...r, from: r.to, to: r.from, type: r.type === "<" ? ">" : r.type === ">" ? "<" : r.type });
/** Read every one-to-many from its many side. */
const manyFirst = (r: Ref) => r.type === "<" ? flipped(r) : r;
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(x => b.includes(x));

/** Is this set of columns a key of its table? Then "many" to one is really one to one. */
function isKey(d: DbDiagram, e: Ref["from"]): boolean {
  const t = d.tables.find(x => x.name === e.table);
  if (!t) return false;
  const pk = t.columns.filter(c => c.pk).map(c => c.name);
  return (pk.length > 0 && sameSet(pk, e.columns)) || (e.columns.length === 1 && !!t.columns.find(c => c.name === e.columns[0])?.unique) || t.indexes.some(i => i.unique && sameSet(i.columns, e.columns));
}
const CARDINALITY = { ">": "many-to-one", "<": "one-to-many", "-": "one-to-one", "<>": "many-to-many" } as const;
const cardinality = (d: DbDiagram, r: Ref): Ref["type"] => r.type === ">" && isKey(d, r.from) ? "-" : r.type;

function compareDatabase(ref: DbDiagram, given: DbDiagram, accept: Accept, report: Report): void {
  const tables = matchNames(ref.tables.map(t => t.name), given.tables.map(t => t.name), accept);
  const columns = new Map<string, Map<string, string>>();
  const refsOf = given.refs.map(manyFirst);
  for (const t of ref.tables) {
    const mine = given.tables.find(x => x.name === tables.get(t.name));
    if (!mine) continue;
    const pairs = matchNames(t.columns.map(c => c.name), mine.columns.map(c => c.name), name => accept(`${t.name}.${name}`));
    // A foreign key under another name still is that key when it references the same table.
    for (const r of ref.refs.map(manyFirst)) {
      if (r.from.table !== t.name || r.from.columns.length !== 1 || pairs.has(r.from.columns[0]!)) continue;
      const target = tables.get(r.to.table);
      const candidates = refsOf.filter(g => g.from.table === mine.name && g.to.table === target && g.from.columns.length === 1 && ![...pairs.values()].includes(g.from.columns[0]!));
      if (candidates.length === 1) pairs.set(r.from.columns[0]!, candidates[0]!.from.columns[0]!);
    }
    columns.set(t.name, pairs);
  }

  for (const t of ref.tables) {
    const mine = given.tables.find(x => x.name === tables.get(t.name));
    if (!report.check("Tables", !!mine, `Missing table ${t.name}.`)) { for (const _ of t.columns) report.check("Columns", false); continue; }
    compareTable(t, mine!, columns.get(t.name)!, report);
  }
  for (const t of given.tables) if (![...tables.values()].includes(t.name)) report.extra.push(`table ${t.name}`);

  const enums = matchNames(ref.enums.map(e => e.name), given.enums.map(e => e.name), accept);
  for (const e of ref.enums) {
    const mine = given.enums.find(x => x.name === enums.get(e.name));
    if (!report.check("Enums", !!mine, `Missing enum ${e.name}.`)) continue;
    const values = matchNames(e.values, mine!.values, v => accept(`${e.name}.${v}`));
    for (const v of e.values) report.check("Enums", values.has(v), `Enum ${mine!.name} is missing the value ${v}.`);
  }
  for (const e of given.enums) if (![...enums.values()].includes(e.name)) report.extra.push(`enum ${e.name}`);

  const left = [...refsOf];
  const wanted = ref.refs.map(manyFirst).map(r => ({ r, mine: undefined as Ref | undefined }));
  const mapped = (e: Ref["from"]) => e.columns.map(c => columns.get(e.table)?.get(c) ?? "");
  for (const sameColumns of [true, false]) for (const w of wanted) {
    if (w.mine) continue;
    const from = tables.get(w.r.from.table), to = tables.get(w.r.to.table);
    if (!from || !to) continue;
    const fits = (g: Ref) => g.from.table === from && g.to.table === to && (!sameColumns || (sameSet(g.from.columns, mapped(w.r.from)) && sameSet(g.to.columns, mapped(w.r.to))));
    const found = left.find(g => fits(g) || fits(flipped(g)));
    if (!found) continue;
    left.splice(left.indexOf(found), 1);
    w.mine = fits(found) ? found : flipped(found);
  }
  for (const { r, mine } of wanted) {
    if (!report.check("Relations", !!mine, `Missing relation: ${describeRef(r)}.`)) continue;
    const want = cardinality(ref, r), got = cardinality(given, mine!);
    report.check("Cardinalities", want === got, `${describeRef(mine!)} is ${CARDINALITY[got]}; the reference has ${CARDINALITY[want]} (${describeRef(r)}).`);
    report.check("Relation columns", sameSet(mine!.from.columns, mapped(r.from)) && sameSet(mine!.to.columns, mapped(r.to)), `${describeRef(mine!)} joins other columns; the reference has ${describeRef(r)}.`);
  }
  for (const r of left) report.extra.push(`relation ${describeRef(r)}`);
}

function compareTable(ref: Table, mine: Table, pairs: Map<string, string>, report: Report): void {
  const names = (list: string[]) => list.length ? list.join(", ") : "none";
  for (const c of ref.columns) {
    const g = mine.columns.find(x => x.name === pairs.get(c.name));
    if (!report.check("Columns", !!g, `${mine.name} is missing the column ${c.name}.`)) continue;
    if (c.type) report.check("Types", !!g!.type && sameType(c.type, g!.type), `${mine.name}.${g!.name} ${g!.type ? `has type ${g!.type}` : "has no type"}; the reference has ${c.type}.`);
    // A primary key is never null and always unique, stated or not.
    if (c.notNull) report.check("Constraints", !!g!.notNull || !!g!.pk, `${mine.name}.${g!.name} should be not null.`);
    if (c.unique) report.check("Constraints", isKey({ notation: "database", tables: [mine], enums: [], refs: [] }, { table: mine.name, columns: [g!.name] }), `${mine.name}.${g!.name} should be unique.`);
  }
  const pk = ref.columns.filter(c => c.pk).map(c => c.name), myPk = mine.columns.filter(c => c.pk).map(c => c.name);
  if (pk.length) report.check("Primary keys", sameSet(pk.map(c => pairs.get(c) ?? ""), myPk), `The primary key of ${mine.name} is ${names(myPk)}; the reference has ${names(pk)}.`);
  for (const i of ref.indexes) if (i.unique) report.check("Constraints", mine.indexes.some(x => x.unique && sameSet(x.columns, i.columns.map(c => pairs.get(c) ?? ""))), `${mine.name} is missing the unique index (${i.columns.join(", ")}).`);
  for (const c of mine.columns) if (![...pairs.values()].includes(c.name)) report.extra.push(`column ${mine.name}.${c.name}`);
}

// ---- problems in the diagram itself ---------------------------------------------------
export function lint(d: Diagram): string[] {
  const out: string[] = [];
  if (d.notation === "uml") {
    const linked = new Set(d.relations.flatMap(r => [r.from, r.to]));
    if (d.classes.length > 1) for (const c of d.classes) if (!linked.has(c.name) && c.kind !== "enum") out.push(`${c.name} is not related to any other class.`);
    const parents = (name: string) => d.relations.filter(r => (r.kind === "inheritance" || r.kind === "realization") && r.from === name).map(r => r.to);
    for (const c of d.classes) {
      const seen = new Set<string>(), queue = parents(c.name);
      while (queue.length) { const p = queue.pop()!; if (seen.has(p)) continue; seen.add(p); queue.push(...parents(p)); }
      if (seen.has(c.name)) out.push(`${c.name} inherits from itself through a cycle.`);
    }
    for (const r of d.relations) {
      const to = d.classes.find(c => c.name === r.to)!, from = d.classes.find(c => c.name === r.from)!;
      if (r.kind === "realization" && to.kind !== "interface") out.push(`${r.from} implements ${r.to}, but ${r.to} is not an interface.`);
      if (r.kind === "inheritance" && to.kind === "interface" && from.kind !== "interface") out.push(`${r.from} extends the interface ${r.to}: a class implements an interface (dashed line).`);
    }
    return out;
  }
  const linked = new Set(d.refs.flatMap(r => [r.from.table, r.to.table]));
  for (const t of d.tables) {
    if (!t.columns.some(c => c.pk)) out.push(`${t.name} has no primary key.`);
    if (d.tables.length > 1 && !linked.has(t.name)) out.push(`${t.name} is not related to any other table.`);
    for (const c of t.columns) if (!c.type) out.push(`${t.name}.${c.name} has no type.`);
  }
  for (const r of d.refs.map(manyFirst)) {
    const type = (e: Ref["from"], i: number) => d.tables.find(t => t.name === e.table)?.columns.find(c => c.name === e.columns[i])?.type;
    r.from.columns.forEach((c, i) => {
      const a = type(r.from, i), b = type(r.to, i);
      if (a && b && !sameType(a, b)) out.push(`${r.from.table}.${c} (${a}) references ${r.to.table}.${r.to.columns[i]} (${b}): the types differ.`);
    });
    if (r.type === ">" && !isKey(d, r.to)) out.push(`${describeRef(r)}: the "one" side is not a primary key or unique.`);
  }
  return out;
}

/** Narrow a saved result for display. */
export function readCheckResult(value: unknown): CheckResult | null {
  const v = value as Partial<CheckResult> | null;
  const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every(s => typeof s === "string");
  if (!v || typeof v !== "object" || !["matches", "differs", "error"].includes(v.status as string)) return null;
  if (!Number.isInteger(v.passed) || !Number.isInteger(v.total) || !strings(v.differences) || !strings(v.extra) || !strings(v.warnings)) return null;
  if (!v.aspects || typeof v.aspects !== "object" || !Object.values(v.aspects).every(a => Array.isArray(a) && a.length === 2 && a.every(Number.isInteger))) return null;
  return v as CheckResult;
}
