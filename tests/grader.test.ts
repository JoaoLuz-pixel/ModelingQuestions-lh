import { test } from "node:test";
import assert from "node:assert/strict";
import { activate } from "../src/backend.ts";
import { answerProblems, definition, instructions, practiceInstructions, probeInstructions, problemDefinition, problemsOf, type Payload } from "../src/contract.ts";
import { gradeModel, readCheckResult } from "../src/grader.ts";
import { matchNames, multiplicity, sameType } from "../src/model/names.ts";

const uml = (reference: string, source: string, more: Partial<Payload> = {}) => gradeModel({ notation: "uml", reference, ...more }, { source, layout: [] });
const db = (reference: string, source: string, more: Partial<Payload> = {}) => gradeModel({ notation: "database", reference, ...more }, { source, layout: [] });

test("names: style, accents, plurals and word order never matter", () => {
  const same = (a: string, b: string) => matchNames([a], [b]).has(a);
  for (const [a, b] of [["Encomenda", "encomendas"], ["cliente_id", "idCliente"], ["Descrição", "descricao"], ["OrderLine", "order_lines"], ["category", "categories"], ["Avião", "avioes"], ["HTTPServer", "http_server"]] as const) assert.ok(same(a, b), `${a} = ${b}`);
  assert.ok(!same("Cliente", "Produto"));
  assert.deepEqual([...matchNames(["order", "orders"], ["orders", "order"])], [["order", "order"], ["orders", "orders"]], "exact names pair first");
});

test("types and multiplicities compare by meaning", () => {
  for (const [a, b] of [["int", "INTEGER"], ["varchar(20)", "text"], ["List<Encomenda>", "Encomenda[]"], ["double", "decimal(10, 2)"], ["LocalDate", "date"], ["bool", "boolean"]] as const) assert.ok(sameType(a, b), `${a} = ${b}`);
  assert.ok(!sameType("int", "String"));
  assert.deepEqual(["*", "0..n", "1..1", "1", "1..* linhas", "0 .. 1", "cliente", undefined].map(multiplicity), ["0..*", "0..*", "1", "1", "1..*", "0..1", undefined, undefined]);
});

const REF = `abstract class Forma {
  - nome: String
  + {abstract} area(): double
}
class Circulo
Forma <|-- Circulo
Cliente "1" -- "0..*" Encomenda
Encomenda "1" *-- "1..*" Linha`;

test("uml: the reference matches itself, also with associations drawn the other way", () => {
  const self = uml(REF, REF);
  assert.equal(self.status, "matches");
  assert.deepEqual(self.extra, []);
  const turned = uml(REF, REF.replace(`Cliente "1" -- "0..*" Encomenda`, `Encomenda "*" -- "1" Cliente`));
  assert.deepEqual(turned.differences, []);
});

test("uml: reports what differs, and extras without counting them", () => {
  const r = uml(REF, `class Forma {
  + nome: int
  + cor: String
}
class Circulo
Circulo <|-- Forma
Cliente "1" -- "1" Encomenda
Encomenda "1" o-- "1..*" Linha
class Loja`);
  assert.equal(r.status, "differs");
  const all = r.differences.join("\n");
  for (const text of [/Forma is a class; the reference has an abstract class/, /nome is public; the reference has private/, /nome has type int/, /missing the method \+ area|missing the method \{abstract\} \+ area/, /points the other way/, /multiplicity at Encomenda is "1"/, /aggregation Encomenda ◇– Linha: the reference has composition/]) assert.match(all, text);
  assert.ok(r.extra.includes("class Loja"));
  assert.ok(r.extra.some(e => e.includes("cor")));
  assert.ok(r.warnings.some(w => /Loja is not related/.test(w)));
});

test("uml: only what the reference states is compared", () => {
  const r = uml("class A { x }\nA -- B", `class A { - x: Coisa }\nA "1" --> "*" B`);
  assert.equal(r.status, "matches");
});

test("uml: aliases, overloads and two relations between the same classes", () => {
  assert.equal(uml("class Order { total }", "class Encomenda { valor }", { aliases: [{ name: "Order", accept: ["Encomenda"] }, { name: "Order.total", accept: ["valor"] }] }).status, "matches");
  assert.equal(uml("class A {\n f(x: int): int\n f(): String\n}", "class A {\n f(): String\n f(a: int): int\n}").status, "matches");
  assert.equal(uml(`A "1" -- "2" B\nA *-- B`, `A *-- B\nA "1" -- "2" B`).status, "matches");
  assert.equal(uml(`Pessoa "1" --> "0..*" Pessoa`, `Pessoa "1" --> "*" Pessoa`).status, "matches");
});

const DB = `Table clientes {
  id int [pk]
  nome varchar [not null]
}
Table encomendas {
  id int [pk]
  cliente_id int [not null]
}
Ref: encomendas.cliente_id > clientes.id`;

test("database: equal designs written differently match", () => {
  assert.equal(db(DB, DB).status, "matches");
  const r = db(DB, `Table Cliente {
  id serial [pk]
  nome text [not null]
}
Table Encomenda {
  id bigint [pk]
  comprador integer [not null]
}
Ref: Cliente.id < Encomenda.comprador`);
  assert.deepEqual(r.differences, [], "a foreign key may have its own name");
});

test("database: keys, constraints, cardinality and relations", () => {
  const r = db(DB, `Table clientes {
  id int
  nome int
}
Table encomendas {
  id int [pk]
  cliente_id int [unique, not null]
}
Ref: encomendas.cliente_id > clientes.id`);
  const all = r.differences.join("\n");
  for (const text of [/primary key of clientes is none; the reference has id/, /nome has type int/, /nome should be not null/, /is one-to-one; the reference has many-to-one/]) assert.match(all, text);
  assert.ok(r.warnings.includes("clientes has no primary key."));
  const none = db(DB, DB.replace(/Ref:.*/, ""));
  assert.deepEqual(none.differences, ["Missing relation: encomendas.cliente_id > clientes.id."]);
});

test("database: a unique foreign key is one-to-one, and composite keys compare as sets", () => {
  const one = "Table a {\n id int [pk]\n}\nTable b {\n id int [pk]\n a_id int [unique]\n}\n";
  assert.equal(db(`${one}Ref: b.a_id - a.id`, `${one}Ref: b.a_id > a.id`).status, "matches");
  const join = (order: string) => `Table l {\n a int\n b int\n indexes {\n (${order}) [pk]\n }\n}`;
  assert.equal(db(join("a, b"), join("b, a")).status, "matches");
});

test("an unreadable answer is an error result, not a crash", () => {
  const r = db(DB, "Table {");
  assert.equal(r.status, "error");
  assert.match(r.message!, /Line 1/);
  assert.ok(readCheckResult(JSON.parse(JSON.stringify(r))));
  assert.equal(readCheckResult({ status: "matches" }), null);
});

test("contract: authoring problems are named", () => {
  assert.equal(problemsOf({ notation: "uml", reference: REF }), undefined);
  assert.match(problemsOf({ notation: "database", reference: REF })![0]!, /reference: Line \d+/);
  assert.match(problemsOf({ notation: "uml", reference: "" })![0]!, /no classes/);
  assert.match(problemsOf({ notation: "uml", reference: REF, starter: "???" })![0]!, /starter: Line 1/);
  assert.match(problemsOf({ notation: "uml", reference: REF, aliases: [{ name: "Forma.x", accept: ["y"] }] })![0]!, /not in the reference/);
  assert.equal(problemsOf({ notation: "uml", reference: REF, aliases: [{ name: "Forma.nome", accept: ["y"] }] }), undefined);
  assert.deepEqual(answerProblems({ notation: "uml", reference: REF }, { source: "", layout: [] }), ["The diagram is empty."]);
  assert.equal(answerProblems({ notation: "uml", reference: REF }, { source: "class A", layout: [] }), undefined);
});

test("instructions: only for learners who study modeling, with no course assumed", () => {
  for (const text of [instructions, probeInstructions, practiceInstructions]) {
    assert.match(text, /^Only when modeling is part of what this learner is studying/);
    assert.match(text, /learning to design or build databases use "database"; for all other modeling, in any subject, use "uml"/);
  }
  for (const text of [definition.probe.description, definition.teach.description, problemDefinition.tool.description]) assert.match(text, /^Only when modeling/);
  assert.doesNotMatch(JSON.stringify([instructions, probeInstructions, practiceInstructions, definition, problemDefinition]), /object-oriented|relational/i);
});

test("backend: registers both types with their checks and cleans up", async () => {
  const live = new Set<string>();
  const add = (name: string) => { live.add(name); return () => { live.delete(name); }; };
  let question: any, problem: any;
  const instructions: string[] = [];
  const stop = activate({
    manifest: { id: "modeling-questions", version: "0.1.0" }, directory: "/nonexistent/dist",
    registerQuestionType(d: unknown) { question = d; return add("question"); },
    registerProblemType(d: unknown) { problem = d; return add("problem"); },
    registerInstructions(i: { agents: string[]; text: string }) { instructions.push(...i.agents); return add(`instructions ${i.agents}`); },
    handle(op: string) { return add(op); },
  } as never);
  assert.deepEqual(instructions.sort(), ["practice", "prober", "teacher"]);
  const input = { question: "?", payload: { notation: "database", reference: DB, modelSolution: "x" } };
  const signal = new AbortController().signal;
  assert.equal((await question.gradeAnswer({ input, answer: { source: DB, layout: [] }, signal })).status, "matches");
  assert.equal((await problem.processSubmission({ input, submission: { source: DB, layout: [] }, signal })).status, "matches");
  stop();
  assert.equal(live.size, 0);
});
