// Mock host: just enough of PluginFrontendContext for the renderers, plus the
// host's key routing (components/plugin-question-keys.ts), never a real host.
const renderers = {};
let settingsMount = null;
const ctx = {
  manifest: { id: "modeling-questions", version: "0.1.0" },
  registerSettings(mount) { settingsMount = mount; return () => { settingsMount = null; }; },
  async call(op) {
    if (op !== "releases") throw new Error(`unexpected ${op}`);
    return { current: "0.1.0", repository: "JoaoLuz-pixel/ModelingQuestions-lh", checkedAt: new Date().toISOString(), releases: [
      { version: "0.2.0", name: "0.2.0", prerelease: false, publishedAt: "2027-01-10T10:00:00Z", notes: "Newer." },
      { version: "0.1.0", name: "0.1.0", prerelease: false, publishedAt: "2026-12-28T10:00:00Z", notes: "First." }] };
  },
  registerQuestionRenderer(r) { renderers.question = r; return () => { delete renderers.question; }; },
  registerProblemRenderer(r) { renderers.problem = r; return () => { delete renderers.problem; }; },
  ui: {
    mountBadge(el, props) { const s = document.createElement("span"); s.className = "mock-badge"; s.textContent = props.text; s.style.color = props.color ?? ""; el.append(s); return { update() {}, dispose() { s.remove(); } }; },
    mountMarkdown(el, props) { const d = document.createElement("div"); d.className = "mock-markdown"; d.textContent = props.text; el.append(d); return { update() {}, dispose() { d.remove(); } }; },
  },
};
const { activate } = await import("/dist/main.js");
const deactivate = activate(ctx);
const host = document.getElementById("host"), headerContainer = document.getElementById("header"), footerContainer = document.getElementById("footer");
let abort = new AbortController(), handle = null;
window.__submits = 0;
window.__published = [];
const fresh = () => { abort.abort(); abort = new AbortController(); handle = null; host.replaceChildren(); footerContainer.replaceChildren(); window.__published = []; return abort.signal; };
const input = (payload) => ({ type: "check", nodeId: "n1", question: "Model it.", statement: "Model it.", mode: "composition", payload });

window.addEventListener("keydown", event => {
  if (!handle || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || !host.contains(event.target)) return;
  const key = event.key === "Enter" && event.shiftKey ? "Shift+Enter" : event.key;
  if (!["Tab", "Enter", "Shift+Enter", "Escape"].includes(key)) return;
  if (handle.handleKeyDown(key) === "handled") { event.preventDefault(); return; }
  if (key === "Enter") { event.preventDefault(); window.__submits++; }
  if (key === "Tab" || key === "Escape") event.preventDefault();
}, true);

window.__edit = async (payload, answer = { status: "empty" }) => {
  const signal = fresh();
  handle = await renderers.question.mountAnswerEditor(host, { chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input: input(payload), signal, active: true, answer,
    // The host hands every published state back, as the real one does.
    onChange(state) { const copy = JSON.parse(JSON.stringify(state)); window.__published.push(copy); queueMicrotask(() => handle?.update({ answer: copy, active: true })); } });
};
window.__answered = async (payload, answer, grading, variant = "teach") => { await renderers.question.mountAnswered(host, { chatId: "c", questionId: "q", variant, contractVersion: 1, input: input(payload), signal: fresh(), answer, grading, headerContainer, footerContainer }); };
window.__submitted = async (payload, submission, processing) => { await renderers.problem.mountSubmitted(host, { chatId: "c", problemId: "p", contractVersion: 1, input: input(payload), signal: fresh(), submission, processing, headerContainer, footerContainer }); };
window.__settings = () => { settingsMount(host, fresh()); };
window.__setActive = (active) => handle.update({ answer: window.__published.at(-1), active });
window.__teardown = () => { abort.abort(); deactivate(); return document.querySelectorAll(".lh-model, .mock-badge, .lh-model-disclosure").length + Object.keys(renderers).length; };
window.__ready = true;
