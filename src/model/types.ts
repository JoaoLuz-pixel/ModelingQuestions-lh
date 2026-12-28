/** The two notations: UML class diagrams, and dbdiagram-style relational diagrams. */
export type Notation = "uml" | "database";

export type Visibility = "+" | "-" | "#" | "~";
export type Member = {
  name: string;
  visibility?: Visibility;
  type?: string;
  /** Present (possibly "") for methods only: the text between the parentheses. */
  params?: string;
  default?: string;
  static?: boolean;
  abstract?: boolean;
};
export const CLASS_KINDS = ["class", "abstract", "interface", "enum"] as const;
export type ClassKind = (typeof CLASS_KINDS)[number];
export type UmlClass = {
  name: string;
  generics?: string;
  kind: ClassKind;
  attributes: Member[];
  methods: Member[];
  /** Enum literals. */
  literals: string[];
};
export const RELATION_KINDS = ["association", "aggregation", "composition", "inheritance", "realization", "dependency"] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];
/**
 * Direction by kind: inheritance/realization go child → parent; aggregation and
 * composition go whole → part; dependency goes user → used; an association is
 * only directional when `directed`.
 */
export type UmlRelation = {
  kind: RelationKind;
  from: string;
  to: string;
  fromMult?: string;
  toMult?: string;
  label?: string;
  directed?: boolean;
};
export type UmlDiagram = { notation: "uml"; classes: UmlClass[]; relations: UmlRelation[] };

export type Column = {
  name: string;
  type?: string;
  pk?: boolean;
  increment?: boolean;
  notNull?: boolean;
  unique?: boolean;
  /** DBML source of the default, quotes or backticks included. */
  default?: string;
  note?: string;
};
export type Index = { columns: string[]; unique?: boolean; name?: string };
export type Table = { name: string; alias?: string; color?: string; note?: string; columns: Column[]; indexes: Index[] };
export type DbEnum = { name: string; values: string[] };
/** ">" many-to-one, "<" one-to-many, "-" one-to-one, "<>" many-to-many. */
export const REF_TYPES = [">", "<", "-", "<>"] as const;
export type RefType = (typeof REF_TYPES)[number];
export type RefEnd = { table: string; columns: string[] };
export type Ref = { from: RefEnd; to: RefEnd; type: RefType; name?: string; settings?: string };
export type DbDiagram = { notation: "database"; tables: Table[]; enums: DbEnum[]; refs: Ref[] };

export type Diagram = UmlDiagram | DbDiagram;

export const LIMITS = { source: 30_000, entities: 80, members: 80, relations: 200, name: 64 };

/** A syntax problem the learner or the teacher can locate. */
export class SourceError extends Error {
  readonly line: number;
  constructor(line: number, message: string) { super(`Line ${line}: ${message}`); this.line = line; }
}
