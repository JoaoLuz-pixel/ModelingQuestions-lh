import { formatDbml, parseDbml } from "./dbml.ts";
import { formatUml, parseUml } from "./uml.ts";
import { LIMITS, type Diagram, type Notation } from "./types.ts";

export type Point = { x: number; y: number };
/** The saved answer: readable source plus where each box was placed. */
export type Placement = { name: string; x: number; y: number };
export type Answer = { source: string; layout: Placement[] };

export function parseSource(notation: Notation, source: string): Diagram {
  if (source.length > LIMITS.source) throw new Error(`The diagram's code can have at most ${LIMITS.source} characters.`);
  return notation === "uml" ? parseUml(source) : parseDbml(source);
}
export const formatSource = (d: Diagram): string => d.notation === "uml" ? formatUml(d) : formatDbml(d);

export const entityNames = (d: Diagram): string[] => d.notation === "uml" ? d.classes.map(c => c.name) : [...d.tables, ...d.enums].map(t => t.name);

/** Narrow a saved value without trusting it. */
export function readAnswerValue(value: unknown): Answer {
  const v = value as { source?: unknown; layout?: unknown } | null;
  if (!v || typeof v !== "object" || typeof v.source !== "string") throw new Error("The answer must have a source.");
  const layout: Placement[] = [];
  if (Array.isArray(v.layout)) for (const item of v.layout as Partial<Placement>[]) {
    if (item && typeof item.name === "string" && Number.isFinite(item.x) && Number.isFinite(item.y)) layout.push({ name: item.name, x: item.x!, y: item.y! });
  }
  return { source: v.source, layout };
}
