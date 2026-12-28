import { test } from "node:test";
import assert from "node:assert/strict";
import { formatDbml, parseColumnLine, parseDbml } from "../src/model/dbml.ts";
import { formatUml, parseMember, parseRelation, parseUml } from "../src/model/uml.ts";

const UML = `@startuml
' a comment
abstract class Forma<T> {
  # nome: String = "x"
  + {abstract} area(): double
  + {static} criar(tipo: String, m: Map<String, Integer>): Forma
  --
}
interface Imprimivel
class Circulo extends Forma implements Imprimivel {
  - raio: double
}
enum Estado { ABERTO, FECHADO }
Cliente "1" --> "0..*" Encomenda : faz
Encomenda "1" *-- "1..*" Linha
Jogador --o Equipa
A <-- B
A ..> B : usa
@enduml`;

test("uml: classes, members, relations and their direction", () => {
  const d = parseUml(UML);
  const forma = d.classes.find(c => c.name === "Forma")!;
  assert.equal(forma.kind, "abstract");
  assert.equal(forma.generics, "T");
  assert.deepEqual(forma.attributes, [{ name: "nome", visibility: "#", type: "String", default: "\"x\"" }]);
  assert.equal(forma.methods[0]!.abstract, true);
  assert.equal(forma.methods[1]!.static, true);
  assert.equal(forma.methods[1]!.params, "tipo: String, m: Map<String, Integer>");
  assert.deepEqual(d.classes.find(c => c.name === "Estado")!.literals, ["ABERTO", "FECHADO"]);
  const rel = (from: string, to: string) => d.relations.find(r => r.from === from && r.to === to);
  assert.equal(rel("Circulo", "Forma")!.kind, "inheritance");
  assert.equal(rel("Circulo", "Imprimivel")!.kind, "realization");
  assert.deepEqual(rel("Cliente", "Encomenda"), { kind: "association", from: "Cliente", to: "Encomenda", fromMult: "1", toMult: "0..*", label: "faz", directed: true });
  assert.equal(rel("Encomenda", "Linha")!.kind, "composition");
  assert.equal(rel("Equipa", "Jogador")!.kind, "aggregation", "the whole comes first");
  assert.deepEqual(rel("B", "A"), { kind: "association", from: "B", to: "A", directed: true });
  assert.equal(rel("A", "B")!.kind, "dependency");
});

test("uml: writing and reading again changes nothing", () => {
  const d = parseUml(UML);
  assert.deepEqual(parseUml(formatUml(d)), d);
});

test("uml: arrows and Java-style members", () => {
  assert.equal(parseRelation("Pai <|-- Filho")!.from, "Filho");
  assert.equal(parseRelation("Pai <|-down- Filho")!.kind, "inheritance");
  assert.equal(parseRelation("X ..|> Y")!.kind, "realization");
  assert.equal(parseRelation("Equipa o-- Jogador")!.kind, "aggregation");
  assert.equal(parseRelation("Equipa -- Jogador")!.directed, undefined);
  assert.equal(parseRelation("A <|--|> B"), null);
  assert.deepEqual(parseMember("private_x"), { name: "private_x" });
  assert.deepEqual(parseMember("- String nome"), { name: "nome", visibility: "-", type: "String" });
  assert.deepEqual(parseMember("+ void run()"), { name: "run", visibility: "+", params: "", type: "void" });
  assert.deepEqual(parseMember("private static final List<String> nomes = null"), { name: "nomes", visibility: "-", static: true, type: "List<String>", default: "null" });
  assert.deepEqual(parseMember("public abstract double area();"), { name: "area", visibility: "+", abstract: true, params: "", type: "double" });
  assert.throws(() => parseMember("- 9x: int"));
  assert.throws(() => parseMember("- 9 lives"));
});

test("uml: errors name the line", () => {
  assert.throws(() => parseUml("class A\n\n???"), /Line 3/);
  assert.throws(() => parseUml("class A {\n - x: int"), /Line 1: A is missing its closing/);
  assert.throws(() => parseUml("class A\nclass A"), /Line 2: A is declared twice/);
});

const DBML = `Project loja { database_type: 'PostgreSQL' }
Table clientes as C [headercolor: #3498DB] {
  id integer [pk, increment] // chave
  "nome completo" varchar(255) [not null, note: 'it\\'s']
  email varchar [unique]
  criado timestamp [default: \`now()\`]
  tags text[]
  Note: 'Quem compra'
}
/* tabelas
   de ligação */
Table linhas {
  encomenda_id int [ref: > encomendas.id]
  produto_id int
  preco decimal(10, 2) [default: 1.5]
  indexes {
    (encomenda_id, produto_id) [pk]
    preco [name: 'ix']
    (preco, produto_id) [unique]
  }
}
Table encomendas { 
  id int [pk]
  cliente_id int [not null]
  estado estado
}
Enum estado {
  aberta [note: 'x']
  fechada
}
Ref fk_c: encomendas.cliente_id > C.id [delete: cascade, update: no action]
Ref { encomendas.id - clientes.id }`;

test("dbml: tables, settings, indexes, enums and references", () => {
  const d = parseDbml(DBML);
  const c = d.tables[0]!;
  assert.equal(c.color, "#3498DB");
  assert.equal(c.note, "Quem compra");
  assert.deepEqual(c.columns[0], { name: "id", type: "integer", pk: true, increment: true });
  assert.deepEqual(c.columns[1], { name: "nome completo", type: "varchar(255)", notNull: true, note: "it's" });
  assert.equal(c.columns[3]!.default, "`now()`");
  assert.equal(c.columns[4]!.type, "text[]");
  const linhas = d.tables[1]!;
  assert.deepEqual(linhas.columns.filter(x => x.pk).map(x => x.name), ["encomenda_id", "produto_id"]);
  assert.equal(linhas.columns[2]!.type, "decimal(10, 2)");
  assert.deepEqual(linhas.indexes, [{ columns: ["preco"], name: "ix" }, { columns: ["preco", "produto_id"], unique: true }]);
  assert.deepEqual(d.enums, [{ name: "estado", values: ["aberta", "fechada"] }]);
  assert.deepEqual(d.refs[1], { from: { table: "encomendas", columns: ["cliente_id"] }, to: { table: "clientes", columns: ["id"] }, type: ">", name: "fk_c", settings: "delete: cascade, update: no action" });
  assert.equal(d.refs.length, 3);
});

test("dbml: writing and reading again changes nothing", () => {
  const d = parseDbml(DBML);
  const again = parseDbml(formatDbml(d));
  assert.deepEqual(again, d);
});

test("dbml: composite, many-to-many and schema references", () => {
  const d = parseDbml("Table core.a {\n x int\n y int\n}\nTable b {\n x int\n y int\n}\nRef: core.a.(x, y) <> b.(x, y)");
  assert.deepEqual(d.refs[0]!.from, { table: "core.a", columns: ["x", "y"] });
  assert.equal(d.refs[0]!.type, "<>");
  assert.deepEqual(parseDbml(formatDbml(d)), d);
});

test("dbml: errors name the line", () => {
  assert.throws(() => parseDbml("Table a {\n  id int [pk]\n}\nRef: a.id > b.id"), /Line 4: There is no table "b"/);
  assert.throws(() => parseDbml("Table a {\n  id int [primary]\n}"), /Line 2: Unknown column setting "primary"/);
  assert.throws(() => parseDbml("Table a {\n  id int"), /Line 1: Table a is missing its closing/);
  assert.throws(() => parseDbml("Table a {\n id int\n id int\n}"), /Line 3: Table a has two columns/);
  assert.throws(() => parseDbml("Tabel a {}"), /Line 1: Expected Table, Ref or Enum/);
  assert.throws(() => parseDbml("Table a {}\nEnum a {}"), /both a table and an enum/);
});

test("dbml: a column typed on the canvas", () => {
  assert.deepEqual(parseColumnLine("total decimal(10,2) [not null]"), { name: "total", type: "decimal(10,2)", notNull: true });
  assert.throws(() => parseColumnLine("a int [ref: > b.id]"), /Draw the relation/);
  assert.throws(() => parseColumnLine(""));
});
