/** Run by scripts/test-hosts.mjs inside one LearnHarness version. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [host, dist] = process.argv.slice(2);
const load = file => import(pathToFileURL(path.join(host, "src", "core", file)).href);
const questions = await load("plugin-questions.ts"), problems = await load("plugin-problems.ts"), validation = await load("plugin-validation.ts");
let question, problem;
createRequire(import.meta.url)(path.join(dist, "backend.cjs")).activate({
  manifest: { id: "modeling-questions", version: "0.0.0" }, directory: dist,
  registerQuestionType(d) { question = questions.preparePluginQuestionType(d); return () => {}; },
  registerProblemType(d) { problem = problems.preparePluginProblemType(d); return () => {}; },
  registerInstructions(i) { assert.ok(i.text.trim() && i.agents.length); return () => {}; },
  handle() { return () => {}; },
});
assert.ok(question && problem);
for (const variant of ["probe", "teach"]) assert.ok(questions.createPluginQuestionParameters(question, variant));

const reference = "Table a {\n  id int [pk]\n}\nTable b {\n  id int [pk]\n  a_id int\n}\nRef: b.a_id > a.id";
const payload = { notation: "database", reference, aliases: [{ name: "a", accept: ["x"] }] };
const ask = p => questions.validatePluginQuestionInput(question, { chatId: "c", variant: "teach", input: { type: "check", nodeId: "n", question: "Model it.", payload: p } });
const good = ask({ ...payload, modelSolution: "Because." });
assert.equal(good.ok, true, JSON.stringify(good));
assert.equal(ask({ ...payload, reference: "Table {", modelSolution: "x" }).ok, false, "a broken reference is refused");
assert.equal(ask(payload).ok, false, "teaching requires a modelSolution");
const probed = questions.validatePluginQuestionInput(question, { chatId: "c", variant: "probe", input: { question: "Model it.", payload } });
assert.equal(probed.ok, true, JSON.stringify(probed));

const answer = { source: reference, layout: [{ name: "a", x: 10, y: -20 }] };
assert.equal(validation.checkPluginSchema(question.answerSchema, answer), true);
assert.equal(validation.checkPluginSchema(problem.submissionSchema, answer), true);
assert.equal(validation.checkPluginSchema(problem.problemSchema, payload), true);
assert.equal(validation.checkPluginSchema(question.answerSchema, { source: 1 }), false);
// The host saves only finite JSON.
const result = await question.gradeAnswer({ input: { payload }, answer, signal: new AbortController().signal });
assert.equal(result.status, "matches");
assert.equal(questions.isPluginQuestionJson(result), true);

// Installed and enabled in the real plugin host: what each agent is offered.
const { createPluginHost } = await import(pathToFileURL(path.join(host, "src", "server", "plugin-host.ts")).href);
const directory = path.join(host, "profile", "plugins");
fs.cpSync(dist, path.join(directory, "modeling-questions", "dist"), { recursive: true });
fs.writeFileSync(path.join(host, "profile", "plugins-state.json"), JSON.stringify({ version: 1, enabled: {}, communityEnabled: true }));
const { version: appVersion } = JSON.parse(fs.readFileSync(path.join(host, "package.json"), "utf8"));
const app = createPluginHost({ directory, appVersion, createServices: () => ({ learning: {}, inference: {}, agents: { dispose: async () => {} }, workers: { dispose: async () => {} }, createBackgroundTool() {} }) });
try {
  await app.initialize();
  await app.setEnabled("modeling-questions", true);
  const offered = agent => {
    const c = app.agentContributions({ chatId: "c", agent }, []);
    assert.equal(c.instructions.length, 1, `${agent} gets its instructions: ${JSON.stringify(app.list?.())}`);
    return [...(c.questionTypes ?? []).map(q => q.definition[q.variant].toolName), ...(c.problemTypes ?? []).map(p => p.definition.tool.toolName)];
  };
  assert.deepEqual(offered("prober"), ["modeling_probe"]);
  assert.deepEqual(offered("teacher"), ["modeling_question"]);
  assert.deepEqual(offered("practice"), ["modeling_problem"]);
} finally { await app.dispose(); }
