import { formatMember } from "../model/uml.ts";
import type { Column, Diagram, Member } from "../model/types.ts";
import type { Point } from "../model/diagram.ts";

/** Sizes are computed from the text, never measured: they are right before the first paint and in tests. */
export const CHAR = 7.23, ROW = 22, GAP = 8;
const HEAD = 32, HEAD_STEREOTYPE = 44, PAD = 30, MIN_W = 130, MAX_W = 420;

export type Section = "attributes" | "methods" | "literals" | "columns" | "values";
export type Row = { section: Section; index: number; y: number; text: string; member?: Member; column?: Column };
export type Box = { name: string; w: number; h: number; head: number; rows: Row[]; /** y of each compartment line. */ dividers: number[]; stereotype?: string };
export type Rect = Point & { w: number; h: number };
export type Side = "left" | "right" | "top" | "bottom";

export function boxesOf(d: Diagram): Box[] {
  const width = (texts: string[]) => Math.ceil(Math.min(MAX_W, Math.max(MIN_W, ...texts.map(t => t.length * CHAR + PAD))) / 10) * 10;
  if (d.notation === "uml") return d.classes.map(c => {
    const stereotype = c.kind === "interface" ? "«interface»" : c.kind === "enum" ? "«enumeration»" : c.kind === "abstract" ? "«abstract»" : undefined;
    const head = stereotype ? HEAD_STEREOTYPE : HEAD;
    const rows: Row[] = [], dividers: number[] = [];
    let y = head;
    const section = (name: Section, items: (Member | string)[]) => {
      dividers.push(y);
      y += GAP / 2;
      items.forEach((m, index) => {
        rows.push(typeof m === "string" ? { section: name, index, y, text: m } : { section: name, index, y, text: formatMember({ ...m, static: false, abstract: false }), member: m });
        y += ROW;
      });
      y += GAP / 2;
    };
    if (c.kind === "enum") section("literals", c.literals);
    if (c.kind !== "enum" || c.attributes.length) section("attributes", c.attributes);
    if (c.kind !== "enum" || c.methods.length) section("methods", c.methods);
    const title = c.generics ? `${c.name}<${c.generics}>` : c.name;
    return { name: c.name, w: width([`${title}  `, stereotype ?? "", ...rows.map(r => r.text)]), h: y, head, rows, dividers, ...(stereotype ? { stereotype } : {}) };
  });
  return [
    ...d.tables.map(t => {
      const rows = t.columns.map((column, index): Row => ({ section: "columns", index, y: HEAD + index * ROW, text: column.name, column }));
      return { name: t.name, w: width([`${t.name}  `, ...t.columns.map(c => `${c.name}   ${c.type ?? ""}${badges(c)}`)]), h: HEAD + Math.max(1, rows.length) * ROW, head: HEAD, rows, dividers: [] };
    }),
    ...d.enums.map(e => {
      const rows = e.values.map((text, index): Row => ({ section: "values", index, y: HEAD + index * ROW, text }));
      return { name: e.name, w: width([`${e.name}  (enum)`, ...e.values]), h: HEAD + Math.max(1, rows.length) * ROW, head: HEAD, rows, dividers: [] };
    }),
  ];
}
/** The small constraint marks after a column's type, as in dbdiagram (NN = not null). */
export const badges = (c: Column) => `${c.unique && !c.pk ? " U" : ""}${c.notNull ? " NN" : ""}`;

// ---- automatic layout ---------------------------------------------------------------
/** [upper, lower]: parents above children and wholes above parts; for databases, the "one" side to the left. */
function hierarchy(d: Diagram): [string, string][] {
  if (d.notation === "uml") return d.relations.map(r => r.kind === "inheritance" || r.kind === "realization" ? [r.to, r.from] : [r.from, r.to]);
  return d.refs.map(r => r.type === ">" ? [r.to.table, r.from.table] : [r.from.table, r.to.table]);
}

export function autoLayout(d: Diagram): Map<string, Point> {
  const boxes = boxesOf(d), byName = new Map(boxes.map(b => [b.name, b]));
  const edges = hierarchy(d).filter(([a, b]) => a !== b && byName.has(a) && byName.has(b));
  const down = new Map<string, string[]>(boxes.map(b => [b.name, []]));
  for (const [a, b] of edges) down.get(a)!.push(b);
  // Longest path from the roots; an edge back into the current path is ignored.
  const order: string[] = [], state = new Map<string, 1 | 2>(), kept = new Map<string, string[]>(boxes.map(b => [b.name, []]));
  const visit = (name: string) => {
    state.set(name, 1);
    for (const next of down.get(name)!) { if (state.get(next) === 1) continue; kept.get(name)!.push(next); if (!state.has(next)) visit(next); }
    state.set(name, 2);
    order.unshift(name);
  };
  const incoming = new Set(edges.map(e => e[1]));
  for (const b of [...boxes.filter(x => !incoming.has(x.name)), ...boxes]) if (!state.has(b.name)) visit(b.name);
  const rank = new Map<string, number>(boxes.map(b => [b.name, 0]));
  for (const name of order) for (const next of kept.get(name)!) rank.set(next, Math.max(rank.get(next)!, rank.get(name)! + 1));
  // A root sits right before what it points to, not at the far end.
  for (const name of [...order].reverse()) if (!incoming.has(name) && kept.get(name)!.length) rank.set(name, Math.max(0, Math.min(...kept.get(name)!.map(n => rank.get(n)!)) - 1));

  const linked = new Set(edges.flat());
  const layers: string[][] = [];
  for (const b of boxes) if (linked.has(b.name)) (layers[rank.get(b.name)!] ??= []).push(b.name);
  const rows = layers.filter(Boolean);
  const neighbours = (name: string) => edges.flatMap(([a, b]) => a === name ? [b] : b === name ? [a] : []);
  for (let sweep = 0; sweep < 6; sweep++) {
    const at = new Map(rows.flatMap(r => r.map((n, i) => [n, (i + 0.5) / r.length] as const)));
    const centre = (n: string) => { const list = neighbours(n).map(x => at.get(x)!); return list.reduce((s, v) => s + v, 0) / list.length; };
    const row = rows[sweep % rows.length];
    if (rows.length > 1 && row) row.sort((a, b) => centre(a) - centre(b));
  }
  const loose = boxes.filter(b => !linked.has(b.name)).map(b => b.name);
  for (let i = 0; i < loose.length; i += 4) rows.push(loose.slice(i, i + 4));

  const horizontal = d.notation === "database";
  const [gapAlong, gapAcross] = horizontal ? [40, 110] : [70, 90];
  const along = (n: string) => horizontal ? byName.get(n)!.h : byName.get(n)!.w;
  const across = (n: string) => horizontal ? byName.get(n)!.w : byName.get(n)!.h;
  const extents = rows.map(r => r.reduce((s, n) => s + along(n), 0) + gapAlong * (r.length - 1));
  const widest = Math.max(0, ...extents);
  const out = new Map<string, Point>();
  let depth = 0;
  rows.forEach((r, i) => {
    let p = (widest - extents[i]!) / 2;
    for (const n of r) { out.set(n, horizontal ? { x: snap(depth), y: snap(p) } : { x: snap(p), y: snap(depth) }); p += along(n) + gapAlong; }
    depth += Math.max(...r.map(across)) + gapAcross;
  });
  return out;
}
export const snap = (v: number) => Math.round(v / 10) * 10;

/** The free place nearest to a point, so a new box never covers another. */
export function freeSpot(taken: Rect[], size: { w: number; h: number }, near: Point): Point {
  const free = (x: number, y: number) => taken.every(r => x + size.w + 30 <= r.x || x >= r.x + r.w + 30 || y + size.h + 30 <= r.y || y >= r.y + r.h + 30);
  const cx = snap(near.x - size.w / 2), cy = snap(near.y - size.h / 2);
  for (let radius = 0; radius < 60; radius++) {
    for (let i = -radius; i <= radius; i++) for (const [dx, dy] of [[i, -radius], [i, radius], [-radius, i], [radius, i]] as const) {
      if (free(cx + dx * 30, cy + dy * 30)) return { x: cx + dx * 30, y: cy + dy * 30 };
    }
  }
  return { x: cx, y: cy };
}

// ---- lines ----------------------------------------------------------------------------
export type Anchor = Point & { side: Side };
export type Route = { a: Anchor; b: Anchor; points: Point[] };
const OUT = 34;

function elbow(a: Anchor, b: Anchor, shift: number): Point[] {
  const horizontal = a.side === "left" || a.side === "right";
  if (a.side === b.side) {
    const far = a.side === "right" ? Math.max(a.x, b.x) + OUT + Math.abs(shift) : a.side === "left" ? Math.min(a.x, b.x) - OUT - Math.abs(shift) : a.side === "bottom" ? Math.max(a.y, b.y) + OUT : Math.min(a.y, b.y) - OUT;
    return horizontal ? [a, { x: far, y: a.y }, { x: far, y: b.y }, b] : [a, { x: a.x, y: far }, { x: b.x, y: far }, b];
  }
  const room = Math.max(0, Math.abs(horizontal ? b.x - a.x : b.y - a.y) / 2 - 26);
  const s = Math.max(-room, Math.min(room, shift));
  if (horizontal) { const x = (a.x + b.x) / 2 + s; return Math.abs(a.y - b.y) < 4 ? [a, b] : [a, { x, y: a.y }, { x, y: b.y }, b]; }
  const y = (a.y + b.y) / 2 + s;
  return Math.abs(a.x - b.x) < 1 ? [a, b] : [a, { x: a.x, y }, { x: b.x, y }, b];
}
const shiftOf = (i: number) => ((i % 5) - 2) * 12;

export function routes(d: Diagram, rects: Map<string, Rect>, boxes: Map<string, Box>): (Route | null)[] {
  if (d.notation === "database") return d.refs.map((r, i) => {
    const a = rects.get(r.from.table), b = rects.get(r.to.table);
    if (!a || !b) return null;
    const y = (rect: Rect, table: string, column: string) => { const box = boxes.get(table)!; return rect.y + (box.rows.find(x => x.text === column)?.y ?? 0) + ROW / 2; };
    const ay = y(a, r.from.table, r.from.columns[0]!), by = y(b, r.to.table, r.to.columns[0]!);
    const [sa, sb]: [Side, Side] = a.x + a.w + 40 <= b.x ? ["right", "left"] : b.x + b.w + 40 <= a.x ? ["left", "right"] : ["right", "right"];
    const A = { x: sa === "right" ? a.x + a.w : a.x, y: ay, side: sa }, B = { x: sb === "right" ? b.x + b.w : b.x, y: by, side: sb };
    return { a: A, b: B, points: elbow(A, B, shiftOf(i)) };
  });

  // Choose sides first, then spread the ends that share a side.
  const picks = d.relations.map(r => {
    const a = rects.get(r.from), b = rects.get(r.to);
    if (!a || !b) return null;
    const gx = Math.max(b.x - a.x - a.w, a.x - b.x - b.w), gy = Math.max(b.y - a.y - a.h, a.y - b.y - b.h);
    const tree = r.kind === "inheritance" || r.kind === "realization";
    let sides: [Side, Side] = ["right", "right"];
    if (gy >= 30 && (tree || gy >= gx || gx < 40)) sides = a.y < b.y ? ["bottom", "top"] : ["top", "bottom"];
    else if (gx >= 20) sides = a.x < b.x ? ["right", "left"] : ["left", "right"];
    return { a, b, sides, tree };
  });
  const groups = new Map<string, { edge: number; end: 0 | 1; order: number }[]>();
  picks.forEach((p, edge) => {
    if (!p) return;
    const r = d.relations[edge]!;
    ([[r.from, p.sides[0], p.b], [r.to, p.sides[1], p.a]] as const).forEach(([name, side, other], end) => {
      const key = `${side} ${name}`;
      const upright = side === "left" || side === "right";
      (groups.get(key) ?? groups.set(key, []).get(key)!).push({ edge, end: end as 0 | 1, order: upright ? other.y + other.h / 2 : other.x + other.w / 2 });
    });
  });
  const share = new Map<string, { at: number; alone: boolean }>();
  for (const list of groups.values()) {
    list.sort((x, y) => x.order - y.order || x.edge - y.edge || x.end - y.end);
    list.forEach((e, i) => share.set(`${e.edge} ${e.end}`, { at: (i + 1) / (list.length + 1), alone: list.length === 1 }));
  }
  return picks.map((p, i) => {
    if (!p) return null;
    const { a, b, sides } = p;
    const upright = sides[0] === "left" || sides[0] === "right";
    const sa = share.get(`${i} 0`)!, sb = share.get(`${i} 1`)!;
    let pa = upright ? a.y + a.h * sa.at : a.x + a.w * sa.at, pb = upright ? b.y + b.h * sb.at : b.x + b.w * sb.at;
    if (sa.alone && sb.alone && sides[0] !== sides[1]) {
      // Two facing boxes with nothing else on those sides: one straight line.
      const lo = Math.max(upright ? a.y : a.x, upright ? b.y : b.x) + 14, hi = Math.min(upright ? a.y + a.h : a.x + a.w, upright ? b.y + b.h : b.x + b.w) - 14;
      if (lo < hi) pa = pb = (lo + hi) / 2;
    }
    const anchor = (rect: Rect, side: Side, at: number): Anchor => side === "left" ? { x: rect.x, y: at, side } : side === "right" ? { x: rect.x + rect.w, y: at, side } : side === "top" ? { x: at, y: rect.y, side } : { x: at, y: rect.y + rect.h, side };
    const A = anchor(a, sides[0], pa), B = anchor(b, sides[1], pb);
    return { a: A, b: B, points: elbow(A, B, p.tree ? 0 : shiftOf(i)) };
  });
}

/** The polyline as a path with rounded corners. */
export function roundedPath(points: Point[], radius = 7): string {
  let path = `M${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i - 1]!, c = points[i]!, n = points[i + 1]!;
    const lp = Math.hypot(c.x - p.x, c.y - p.y), ln = Math.hypot(n.x - c.x, n.y - c.y), r = Math.min(radius, lp / 2, ln / 2);
    if (!r) continue;
    path += ` L${c.x + ((p.x - c.x) * r) / lp} ${c.y + ((p.y - c.y) * r) / lp} Q${c.x} ${c.y} ${c.x + ((n.x - c.x) * r) / ln} ${c.y + ((n.y - c.y) * r) / ln}`;
  }
  const end = points.at(-1)!;
  return `${path} L${end.x} ${end.y}`;
}
/** The middle of the longest stretch, where a label fits best. */
export function labelPoint(points: Point[]): Point {
  let best = { x: points[0]!.x, y: points[0]!.y }, length = -1;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!, l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l > length) { length = l; best = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
  }
  return best;
}
