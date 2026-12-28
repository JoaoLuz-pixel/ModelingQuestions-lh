import { formatColumn, parseColumnLine } from "../model/dbml.ts";
import { entityNames } from "../model/diagram.ts";
import type { Column, DbDiagram, Diagram, Member } from "../model/types.ts";
import { LIMITS } from "../model/types.ts";
import { formatMember, isClassName, parseMember } from "../model/uml.ts";
import type { Section } from "./geometry.ts";

/** Pure changes to a diagram, made on a copy the canvas owns. Errors are sentences for the learner. */
export function listOf(d: Diagram, entity: string, section: Section): (Member | Column | string)[] | undefined {
  if (d.notation === "uml") {
    const c = d.classes.find(x => x.name === entity);
    return section === "attributes" ? c?.attributes : section === "methods" ? c?.methods : section === "literals" ? c?.literals : undefined;
  }
  return section === "columns" ? d.tables.find(t => t.name === entity)?.columns : section === "values" ? d.enums.find(e => e.name === entity)?.values : undefined;
}

export function rowText(d: Diagram, entity: string, section: Section, index: number): string {
  const item = listOf(d, entity, section)?.[index];
  if (item === undefined) return "";
  if (typeof item === "string") return item;
  return section === "columns" ? formatColumn(item as Column) : formatMember(item as Member);
}

/** Write a row typed on the canvas; an index past the end adds one. Returns where it landed. */
export function setRow(d: Diagram, entity: string, section: Section, index: number, text: string): { section: Section; index: number } {
  const list = listOf(d, entity, section);
  if (!list) throw new Error("That row no longer exists.");
  if (index >= list.length && list.length >= LIMITS.members) throw new Error(`At most ${LIMITS.members} rows.`);
  const value = text.trim();
  if (section === "literals" || section === "values") {
    if (section === "literals" ? !isClassName(value) : !value || value.length > LIMITS.name) throw new Error("Write one value, for example OPEN.");
    if (list.some((x, i) => i !== index && x === value)) throw new Error(`${value} is already there.`);
    list[index] = value;
    return { section, index };
  }
  if (section === "columns") {
    const column = parseColumnLine(value), old = list[index] as Column | undefined;
    if ((list as Column[]).some((c, i) => i !== index && c.name === column.name)) throw new Error(`${entity} already has a column called ${column.name}.`);
    list[index] = column;
    if (old && old.name !== column.name) renameColumn(d as DbDiagram, entity, old.name, column.name);
    return { section, index };
  }
  const member = parseMember(value);
  const target: Section = member.params !== undefined ? "methods" : "attributes";
  if (target === section) { list[index] = member; return { section, index }; }
  // "area()" typed among the attributes is a method.
  if (index < list.length) list.splice(index, 1);
  const other = listOf(d, entity, target)!;
  other.push(member);
  return { section: target, index: other.length - 1 };
}

function renameColumn(d: DbDiagram, table: string, from: string, to: string): void {
  const swap = (list: string[]) => list.map(c => c === from ? to : c);
  for (const r of d.refs) for (const e of [r.from, r.to]) if (e.table === table) e.columns = swap(e.columns);
  for (const i of d.tables.find(t => t.name === table)!.indexes) i.columns = swap(i.columns);
}

export function deleteRow(d: Diagram, entity: string, section: Section, index: number): void {
  const list = listOf(d, entity, section);
  const [gone] = list?.splice(index, 1) ?? [];
  if (gone === undefined || d.notation !== "database" || section !== "columns") return;
  const name = (gone as Column).name;
  d.refs = d.refs.filter(r => ![r.from, r.to].some(e => e.table === entity && e.columns.includes(name)));
  const table = d.tables.find(t => t.name === entity)!;
  table.indexes = table.indexes.filter(i => !i.columns.includes(name));
}

export function renameEntity(d: Diagram, from: string, text: string): string {
  let name = text.trim();
  let generics: string | undefined;
  if (d.notation === "uml") {
    const m = /^([^<]*)<(.+)>$/.exec(name);
    if (m) { name = m[1]!.trim(); generics = m[2]!.trim(); }
    if (!isClassName(name)) throw new Error("A class name starts with a letter and has only letters, digits and _.");
  } else if (!name || name.length > LIMITS.name || /["\n]/.test(name) || name.split(".").some(p => !p.trim())) throw new Error(`Names need 1–${LIMITS.name} characters, without quotes.`);
  if (name !== from && entityNames(d).includes(name)) throw new Error(`There is already something called ${name}.`);
  if (d.notation === "uml") {
    const c = d.classes.find(x => x.name === from)!;
    c.name = name;
    if (generics) c.generics = generics; else delete c.generics;
    for (const r of d.relations) { if (r.from === from) r.from = name; if (r.to === from) r.to = name; }
    return name;
  }
  const table = d.tables.find(t => t.name === from), e = d.enums.find(x => x.name === from);
  if (table) { table.name = name; for (const r of d.refs) for (const side of [r.from, r.to]) if (side.table === from) side.table = name; }
  else if (e) { e.name = name; for (const t of d.tables) for (const c of t.columns) if (c.type === from) c.type = name; }
  return name;
}

export function deleteEntity(d: Diagram, name: string): void {
  if (d.notation === "uml") { d.classes = d.classes.filter(c => c.name !== name); d.relations = d.relations.filter(r => r.from !== name && r.to !== name); return; }
  d.tables = d.tables.filter(t => t.name !== name);
  d.enums = d.enums.filter(e => e.name !== name);
  d.refs = d.refs.filter(r => r.from.table !== name && r.to.table !== name);
}

export function freshName(d: Diagram, base: string): string {
  const names = new Set(entityNames(d));
  for (let i = 1; ; i++) if (!names.has(`${base}${i}`)) return `${base}${i}`;
}
