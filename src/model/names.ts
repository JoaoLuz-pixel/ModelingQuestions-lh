/** Loose comparison of names and types: style never counts as a modeling mistake. */
const words = (name: string): string[] => name
  .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
  .normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const singular = (w: string) => w.length > 3 ? w.replace(/(?:ies|y)$/, "i").replace(/(?:oes|aos|ao)$/, "ao").replace(/es$/, "e").replace(/s$/, "").replace(/e$/, "") : w;

/** Stronger matches first: spelling, then plural, then word order (id_cliente = clienteId). */
const forms: ((name: string) => string)[] = [
  name => name,
  name => words(name).join(""),
  name => words(name).map(singular).join(""),
  name => words(name).map(singular).sort().join(" "),
];

/** Pair every wanted name with at most one of the given ones. */
export function matchNames(wanted: readonly string[], given: readonly string[], accept: (name: string) => readonly string[] = () => []): Map<string, string> {
  const pairs = new Map<string, string>(), used = new Set<string>();
  for (const form of forms) for (const name of wanted) {
    if (pairs.has(name)) continue;
    const targets = new Set([name, ...accept(name)].map(form));
    const found = given.find(g => !used.has(g) && targets.has(form(g)));
    if (found !== undefined) { pairs.set(name, found); used.add(found); }
  }
  return pairs;
}

const FAMILIES: Record<string, string> = {};
const family = (name: string, types: string) => { for (const t of types.split(" ")) FAMILIES[t] = name; };
family("integer", "int integer long short byte bigint smallint tinyint mediumint serial bigserial smallserial int2 int4 int8 number biginteger inteiro entier uint");
family("decimal", "decimal numeric float double real money bigdecimal doubleprecision float4 float8 single");
family("text", "string str text varchar char character charactervarying nvarchar nchar varchar2 clob longtext mediumtext tinytext citext texto chaine");
family("boolean", "boolean bool bit booleano logical");
family("date", "date datetime timestamp timestamptz timestampwithtimezone timestampwithouttimezone localdate localdatetime zoneddatetime offsetdatetime instant datetime2 calendar");
family("time", "time localtime timetz duration interval");
family("uuid", "uuid guid uniqueidentifier");
family("binary", "blob bytea binary varbinary");
family("json", "json jsonb");
family("void", "void unit");

const COLLECTION = /^(?:list|arraylist|linkedlist|collection|set|hashset|treeset|vector|array|iterable|sequence|queue|deque)<(.+)>$/;
/** "VARCHAR(80)" → "text", "List<Order>" and "Order[]" → "order[]". */
export function typeFamily(type: string): string {
  const t = type.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, "").replace(/\?$/, "");
  const collection = COLLECTION.exec(t);
  if (collection) return `${typeFamily(collection[1]!)}[]`;
  if (t.endsWith("[]")) return `${typeFamily(t.slice(0, -2))}[]`;
  const bare = t.replace(/\([^)]*\)/g, "").replace(/unsigned$/, "").replace(/^java\.\w+\./, "");
  return FAMILIES[bare] ?? words(bare).map(singular).join("");
}
export const sameType = (a: string, b: string) => typeFamily(a) === typeFamily(b);

/** The cardinality in a relation end: "0..*", "*", "1", also when a role follows it. */
export function multiplicity(text: string | undefined): string | undefined {
  const m = /^\s*[+\-#~]?\s*(\d+|\*|[nm])(?:\s*\.\.\s*(\d+|\*|[nm]))?(?![\p{L}])/iu.exec(text ?? "");
  if (!m) return undefined;
  const many = (s: string) => /^[*nm]$/i.test(s) ? "*" : s;
  const low = many(m[1]!), high = m[2] === undefined ? undefined : many(m[2]);
  if (high === undefined) return low === "*" ? "0..*" : low;
  return low === high ? (low === "*" ? "0..*" : low) : `${low}..${high}`;
}
