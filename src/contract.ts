import type { PluginProblemTypeDefinition, PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import { entityNames, parseSource, readAnswerValue } from "./model/diagram.ts";
import { LIMITS, type Diagram, type Notation } from "./model/types.ts";

export const QUESTION_TYPE_ID = "modeling";
export const PROBLEM_TYPE_ID = "modeling";
export const CONTRACT_VERSION = 1;
export const SUPPORTED_RENDER_VERSIONS = [1];

export type Alias = { name: string; accept: string[] };
export type Payload = {
  notation: Notation;
  /** The expected diagram, in the notation's language. Never shown before submission. */
  reference: string;
  starter?: string;
  aliases?: Alias[];
};

// ---- schemas ----------------------------------------------------------------
const payloadProperties = {
  notation: { type: "string", enum: ["uml", "database"], description: "\"database\": when the learner is learning to design or build databases; tables and references, written in DBML (dbdiagram.io). \"uml\": any other modeling, whatever the subject; a class diagram, written in PlantUML." },
  reference: { type: "string", minLength: 1, maxLength: LIMITS.source, description: "Required. The expected diagram as PlantUML (uml) or DBML (database). The learner's diagram is compared with it on exactly what it states, so leave out any detail that should not count (e.g. types, visibility or multiplicities)." },
  starter: { type: "string", maxLength: LIMITS.source, description: "Optional diagram the learner starts from, in the same language: one to complete, extend or correct. Omit for an empty canvas." },
  aliases: {
    type: "array", maxItems: 100,
    description: "Optional other names to accept. Case, accents, plurals, underscores and word order never matter, so list only real synonyms or translations.",
    items: {
      type: "object",
      properties: {
        name: { type: "string", description: "A name in the reference: \"Order\", or \"Order.total\" for a member or column." },
        accept: { type: "array", minItems: 1, maxItems: 20, items: { type: "string" }, description: "Alternative names, without the class or table: [\"Purchase\"]." },
      },
      required: ["name", "accept"],
      additionalProperties: false,
    },
  },
};
export const answerSchema = {
  type: "object",
  properties: {
    source: { type: "string", maxLength: LIMITS.source, description: "The diagram, as PlantUML or DBML." },
    layout: {
      type: "array", maxItems: LIMITS.entities * 2,
      items: { type: "object", properties: { name: { type: "string" }, x: { type: "number" }, y: { type: "number" } }, required: ["name", "x", "y"], additionalProperties: false },
      description: "Where each box was placed. No meaning for the model.",
    },
  },
  required: ["source", "layout"],
  additionalProperties: false,
};

// ---- instructions -------------------------------------------------------------
/** When these questions apply at all: most sessions have nothing to do with modeling. */
const scope = `Only when modeling is part of what this learner is studying: their goal, plan, material or messages mention modeling, diagrams, or designing a structure of classes, entities or tables. Otherwise ignore this tool completely: never use it, suggest it or steer the lesson towards modeling, and a subject that merely could be drawn as a diagram, or only uses code or SQL, is not a reason. If the learner asks for a modeling question, use it. `;

const languages = `Choose the notation from what this learner is studying, never from an assumed course. When they are learning to design or build databases use "database"; for all other modeling, in any subject, use "uml". Take the domain and the vocabulary from their own material. "uml" is a class diagram (things, their attributes and operations, and how they relate): if the lesson is about another kind of diagram, such as sequence, state, activity or use case, don't use this tool. UML is written in PlantUML class syntax:
abstract class Shape {
  - name: String
  + {abstract} area(): double
}
interface Printable
enum State { OPEN, CLOSED }
Shape <|-- Circle
Printable <|.. Circle
Customer "1" --> "0..*" Order : places
Order "1" *-- "1..*" OrderLine
Team o-- Player
Order ..> Invoice
(<|-- inheritance, <|.. realization, *-- composition, o-- aggregation, -- association, --> directed association, ..> dependency; + - # ~ visibility; {static}, {abstract}.) Databases are written in DBML:
Table orders {
  id integer [pk, increment]
  customer_id integer [not null]
  total decimal(10,2)
  indexes { (customer_id, total) [unique] }
}
Enum status { open closed }
Ref: orders.customer_id > customers.id
(> many-to-one, < one-to-many, - one-to-one, <> many-to-many; put enum values on separate lines; a composite primary key is indexes { (a, b) [pk] }.) `;

const checking = `The learner builds the diagram on a canvas, or types the same language in a code panel that stays in sync, as in dbdiagram. The question text must describe the domain and its rules clearly enough to derive the model, say which level of detail you expect (types, visibility, multiplicities, methods, keys), and never contain the reference. Write names in the learner's language. On submission the plugin compares the diagram with your reference on what the reference states and returns: status matches/differs/error, passed/total with counts per aspect, differences, extra elements the reference does not have, and warnings about the diagram itself (no primary key, inheritance cycles, mismatched key types). The answer's source field is the learner's diagram in the same language: always read it. The result is an observation, not a verdict: a design that differs from the reference can be equally valid (another name, a surrogate key, an association instead of an aggregation), so judge the model against the domain rules and the learner's thinking, and discuss the consequences of their choices.`;

export const instructions = `${scope}When a teaching prediction or understanding check is best answered by modeling, you may use modeling_question: designing, completing or correcting a UML class diagram or a database diagram. Supply notation, a reference, optional starter and aliases, and always a modelSolution: Markdown explaining the modeling decisions, shown with the reference diagram only after submission. ${languages}${checking}`;
export const probeInstructions = `${scope}When probing how the learner already models, you may use modeling_probe: one small diagram to design, complete or correct often shows more than asking about it. Keep it short, two to four classes or tables, and choose a case where different mental models give different diagrams (what becomes its own class or table, which side holds the key, a multiplicity, a many-to-many). Supply notation, a reference, and optional starter and aliases. ${languages}The learner draws on a canvas or types the same language. The question text must state the domain rules needed to derive the model and never contain the reference. You then receive their diagram as text in the answer's source field, their thinking, and what differs from the reference. Read the diagram itself: a difference is evidence of how they think, not a verdict, and another design can be equally valid. This measures, it does not teach: the learner is not shown the reference or the differences, so don't explain the solution either.`;
export const practiceInstructions = `${scope}When a practice problem is best solved by modeling, use modeling_problem: designing, completing or correcting a UML class diagram or a database diagram. Supply the host's statement, mode, optional target and committed modelSolution, plus payload:{notation,reference,starter?,aliases?}. Commit modelSolution when posing, not after seeing submissions, and include the reference in it as a plantuml or dbml code block with the reasoning. ${languages}${checking} A practice problem accepts repeated submissions; each result is an observation on that attempt. The learner sees only the counts per aspect and the warnings, not the differences, so give hints without revealing the reference. Only the existing conclude tool records your assessment and closes the problem; the host then reveals the committed modelSolution. Do not reveal it before conclusion.`;

const teach = {
  toolName: "modeling_question",
  description: "Only when modeling is part of what the learner is studying. Ask them to design, complete or correct a model in a visual diagram editor: a database diagram in dbdiagram's style (notation \"database\", DBML) when they are learning to build databases, or a UML class diagram (notation \"uml\", PlantUML) for any other modeling. Supply a reference diagram to compare with, an optional starter, and a required Markdown modelSolution. You then receive the learner's diagram as text, their thinking, and the differences from the reference.",
};

/** Named apart from the teach tool: their inputs differ (no type or nodeId here). */
const probe = {
  toolName: "modeling_probe",
  description: "Only when modeling is part of what the learner is studying. Probe how they model with one small diagram to design, complete or correct in a visual editor: a database diagram in dbdiagram's style (notation \"database\", DBML) when they are learning to build databases, or a UML class diagram (notation \"uml\", PlantUML) for any other modeling. Supply a reference diagram to compare with and an optional starter. You then receive the learner's diagram as text, their thinking, and the differences from the reference, which the learner does not see.",
};

export const definition = {
  id: QUESTION_TYPE_ID,
  label: "Modeling question",
  contractVersion: CONTRACT_VERSION,
  showThinking: true,
  questionSchema: {
    type: "object",
    properties: {
      ...payloadProperties,
      modelSolution: { type: "string", pattern: "\\S", description: "Markdown explanation authored with the question. Required for modeling_question, omitted for modeling_probe: why the model has these classes or tables, relations and multiplicities. The reference is drawn separately. Shown only after submission." },
    },
    required: ["notation", "reference"],
    additionalProperties: false,
  },
  answerSchema,
  // One schema serves both phases, so the teaching requirement is checked here.
  validateQuestion(context) {
    const problems = problemsOf(context.input.payload) ?? [];
    if (context.variant === "teach" && (context.input.payload as { modelSolution?: unknown }).modelSolution === undefined) problems.push("modelSolution is required: explain the modeling decisions in Markdown.");
    return problems.length ? problems : undefined;
  },
  validateAnswer(context) { return answerProblems(context.input.payload, context.answer); },
  probe,
  teach,
} satisfies PluginQuestionTypeDefinition;

export const problemDefinition = {
  id: PROBLEM_TYPE_ID,
  label: "Modeling problem",
  contractVersion: CONTRACT_VERSION,
  tool: {
    toolName: "modeling_problem",
    description: "Only when modeling is part of what the learner is studying. Pose a modeling practice problem in a visual diagram editor: a database diagram in dbdiagram's style (notation \"database\", DBML) when they are learning to build databases, or a UML class diagram (notation \"uml\", PlantUML) for any other modeling. In payload supply the notation, a reference diagram to compare with, and an optional starter. Commit the Markdown modelSolution in the host's common field. Each submission is compared and returns observations; use the existing conclude tool to assess and close.",
  },
  problemSchema: { type: "object", properties: payloadProperties, required: ["notation", "reference"], additionalProperties: false },
  submissionSchema: answerSchema,
  validateProblem(context) { return problemsOf(context.input.payload); },
  validateSubmission(context) { return answerProblems(context.input.payload, context.submission); },
} satisfies PluginProblemTypeDefinition;

// ---- reading and validation -------------------------------------------------------
export function readPayload(value: unknown): Payload {
  const p = value as Partial<Payload> | null;
  if (!p || typeof p !== "object" || (p.notation !== "uml" && p.notation !== "database") || typeof p.reference !== "string") throw new Error("The question needs a notation (uml or database) and a reference diagram.");
  return {
    notation: p.notation, reference: p.reference,
    ...(typeof p.starter === "string" ? { starter: p.starter } : {}),
    ...(Array.isArray(p.aliases) ? { aliases: p.aliases.filter(a => a && typeof a.name === "string" && Array.isArray(a.accept)) } : {}),
  };
}

const memberNames = (d: Diagram, entity: string): string[] => {
  if (d.notation === "uml") { const c = d.classes.find(x => x.name === entity); return c ? [...c.attributes.map(m => m.name), ...c.methods.map(m => m.name), ...c.literals] : []; }
  return d.tables.find(t => t.name === entity)?.columns.map(c => c.name) ?? d.enums.find(e => e.name === entity)?.values ?? [];
};

export function problemsOf(value: unknown): string[] | undefined {
  let payload: Payload;
  try { payload = readPayload(value); } catch (error) { return [(error as Error).message]; }
  const problems: string[] = [];
  let reference: Diagram | undefined;
  try {
    reference = parseSource(payload.notation, payload.reference);
    if (!entityNames(reference).length) problems.push(`reference has no ${payload.notation === "uml" ? "classes" : "tables"}.`);
  } catch (error) { problems.push(`reference: ${(error as Error).message}`); }
  if (payload.starter !== undefined) try { parseSource(payload.notation, payload.starter); } catch (error) { problems.push(`starter: ${(error as Error).message}`); }
  if (reference) for (const { name } of payload.aliases ?? []) {
    const known = entityNames(reference).some(e => e === name || (name.startsWith(`${e}.`) && memberNames(reference, e).includes(name.slice(e.length + 1))));
    if (!known) problems.push(`aliases: "${name}" is not in the reference.`);
  }
  return problems.length ? problems : undefined;
}

export function answerProblems(payload: unknown, answer: unknown): string[] | undefined {
  try {
    const { notation } = readPayload(payload);
    if (!entityNames(parseSource(notation, readAnswerValue(answer).source)).length) return ["The diagram is empty."];
    return undefined;
  } catch (error) { return [(error as Error).message]; }
}
