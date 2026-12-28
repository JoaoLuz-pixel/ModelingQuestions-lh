/* Drives the BUILT plugin (dist/) in Electron with real mouse/keyboard input and a
 * mock host page. Usage, after `npm run build`:
 *   <electron> tests/browser/run.cjs <uml|database|views> [screenshot-dir] */
const { app, BrowserWindow } = require("electron");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..", "..");
const args = process.argv.slice(process.argv.findIndex(a => a.endsWith("run.cjs")) + 1).filter(a => !a.startsWith("-"));
const [scenario, shots] = args;
// Scenarios run at the same time: each needs its own profile.
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "lh-modeling-")));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" }).end(fs.readFileSync(file));
});
let grade, process_;
require(path.join(root, "dist", "backend.cjs")).activate({
  registerQuestionType(d) { grade = d.gradeAnswer; return () => {}; },
  registerProblemType(d) { process_ = d.processSubmission; return () => {}; },
  registerInstructions() { return () => {}; }, handle() { return () => {}; },
  manifest: { id: "modeling-questions", version: "0.0.0" }, directory: path.join(root, "dist"),
});

const UML_REF = `abstract class Shape {\n  - name: String\n  + {abstract} area(): double\n}\nclass Circle {\n  - radius: double\n}\ninterface Drawable {\n  + draw(): void\n}\nclass Drawing {\n  - title: String\n}\nShape <|-- Circle\nDrawable <|.. Shape\nDrawing "1" *-- "0..*" Shape : contains`;
const DB_REF = `Table customers {\n  id integer [pk]\n  name varchar [not null]\n}\nTable orders {\n  id integer [pk]\n  customer_id integer [not null]\n}\nRef: orders.customer_id > customers.id`;
const payloadOf = (notation, reference, more = {}) => ({ notation, reference, modelSolution: "Because.", ...more });

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const win = new BrowserWindow({ width: 900, height: 1000, show: false, webPreferences: { offscreen: true } });
  const page = win.webContents;
  const errors = [];
  page.on("console-message", (event) => { if (event.level === "error" && !/favicon/.test(event.sourceId + event.message)) errors.push(event.message); });
  await win.loadURL(`http://127.0.0.1:${server.address().port}/tests/browser/harness.html`);
  const js = (code) => page.executeJavaScript(code);
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  for (let i = 0; i < 100 && !(await js("window.__ready === true")); i++) await wait(50);
  const settle = () => js("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  const call = (name, ...a) => js(`window.${name}(${a.map(x => JSON.stringify(x)).join(", ")})`);
  const at = async (selector) => {
    const p = await js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
    assert.ok(p, `missing ${selector}`);
    return p;
  };
  const mouse = (type, { x, y }, extra = {}) => page.sendInputEvent({ type, x, y, button: "left", clickCount: 1, ...extra });
  const click = async (selector, times = 1) => { const p = typeof selector === "string" ? await at(selector) : selector; mouse("mouseMove", p); for (let i = 1; i <= times; i++) { mouse("mouseDown", p, { clickCount: i }); mouse("mouseUp", p, { clickCount: i }); } await settle(); };
  const drag = async (from, to) => {
    const a = typeof from === "string" ? await at(from) : from, b = typeof to === "string" ? await at(to) : to;
    mouse("mouseMove", a); await settle(); mouse("mouseDown", a);
    for (let i = 1; i <= 5; i++) { mouse("mouseMove", { x: Math.round(a.x + (b.x - a.x) * i / 5), y: Math.round(a.y + (b.y - a.y) * i / 5) }); await wait(8); }
    mouse("mouseUp", b); await settle();
  };
  const key = async (keyCode, modifiers = []) => { page.sendInputEvent({ type: "keyDown", keyCode, modifiers }); page.sendInputEvent({ type: "keyUp", keyCode, modifiers }); await settle(); };
  const type = async (text) => { await page.insertText(text); await settle(); };
  const press = async (text) => { await js(`document.querySelectorAll("button").forEach(b => b.dataset.test = [...b.childNodes].filter(n => n.nodeName !== "svg").map(n => n.textContent).join("").trim())`); await js(`document.querySelector('button[data-test=${JSON.stringify(text)}]')?.scrollIntoView({ block: "nearest", inline: "nearest" })`); await click(`button[data-test="${text}"]`); };
  const last = () => js("window.__published.at(-1)");
  const source = async () => (await last()).value.source;
  const box = (name) => `[data-entity="${name}"]`;
  const head = (name) => `${box(name)} .lh-model__head`;
  const row = (name, r) => `${box(name)} [data-row="${r}"]`;
  const status = () => js("document.querySelector('.lh-model__status').textContent");
  const shot = async (name) => { if (!shots) return; await settle(); await wait(300); const card = name.endsWith("-editor") ? await js(`(() => { const r = document.querySelector(".lh-model").getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()`) : undefined; fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `${name}.png`), (await page.capturePage(card)).toPNG()); };
  const signal = new AbortController().signal;

  if (scenario === "uml") {
    const payload = payloadOf("uml", UML_REF);
    await call("__edit", payload); await settle();
    assert.equal((await last()).status, "unready", "an empty diagram can't be submitted");

    // Name, then Tab to the attributes, Enter for the next one, Tab to the methods.
    await press("+ Abstract class");
    await type("Shape"); await key("Tab");
    await type("- name: String"); await key("Enter"); await key("Tab");
    await type("+ area(): double"); await key("Enter"); await key("Escape");
    assert.equal(await source(), "abstract class Shape {\n  - name: String\n  + area(): double\n}\n");
    assert.equal((await last()).status, "ready");
    assert.equal(await js("window.__submits"), 0, "Enter in a field never submits");
    await click(row("Shape", "methods:0")); await press("Abstract");
    assert.match(await source(), /\{abstract\} \+ area/);

    await press("+ Class"); await type("Circle"); await key("Tab"); await type("- radius: double"); await key("Enter"); await key("Escape");
    await press("+ Interface"); await type("Drawable"); await key("Tab"); await key("Tab"); await type("+ draw(): void"); await key("Enter"); await key("Escape");
    await press("+ Class"); await type("Drawing"); await key("Tab"); await type("- title: String"); await key("Enter"); await key("Escape");
    await press("Fit");

    // Relations: click-click and drag.
    await press("Inheritance"); await click(head("Circle")); await click(head("Shape"));
    await press("Realization"); await drag(head("Shape"), head("Drawable"));
    await press("Composition"); await click(head("Drawing")); await click(head("Shape"));
    assert.match(await source(), /Circle --\|> Shape\nShape \.\.\|> Drawable\nDrawing \*-- Shape/);
    // The new relation is selected: its ends are edited below.
    const field = async (i, text) => { await js(`[...document.querySelectorAll(".lh-model__props input")].forEach((e, i) => e.id = "f" + i)`); await click(`#f${i}`); await type(text); await key("Enter"); };
    await field(0, "1"); await field(1, "0..*"); await field(2, "contains");
    assert.match(await source(), /Drawing "1" \*-- "0\.\.\*" Shape : contains/);
    assert.equal(await js("window.__submits"), 0);

    const result = await grade({ input: { payload }, answer: (await last()).value, signal });
    assert.equal(result.status, "matches", JSON.stringify(result));
    await key("Escape"); await press("Arrange");
    // The end texts sit next to their line at any zoom.
    assert.equal(await js(`(() => { const e = document.querySelector('[data-relation="2"]'); const l = e.querySelector(".lh-model__line").getBoundingClientRect(); return [...e.querySelectorAll("text")].every(t => { const r = t.getBoundingClientRect(); return r.left < l.right + 25 && r.right > l.left - 25 && r.top < l.bottom + 10 && r.bottom > l.top - 25; }); })()`), true);
    await shot("uml-editor");

    // Rename in place, keep relations; a bad row keeps its field open.
    await click(head("Circle"), 2); await key("A", ["control"]); await type("Disc"); await key("Enter");
    assert.match(await source(), /Disc --\|> Shape/);
    await click(row("Disc", "attributes:0"), 2); await key("A", ["control"]); await type("- 9 lives"); await key("Enter");
    assert.equal(await js(`document.querySelectorAll(".lh-model__inline.is-invalid").length`), 1);
    await key("Escape");
    assert.match(await source(), /radius: double/);

    // Delete, undo, redo; moving a box is one undo step.
    await click(head("Disc")); await key("Delete");
    assert.ok(!/Disc/.test(await source()));
    await key("Z", ["control"]); assert.match(await source(), /Disc --\|> Shape/);
    const place = async (name) => (await last()).value.layout.find(l => l.name === name);
    const before = await place("Drawing"), p = await at(head("Drawing"));
    await drag(p, { x: p.x + 60, y: p.y + 10 });
    assert.notDeepEqual(await place("Drawing"), before);
    await key("Z", ["control"]); assert.deepEqual(await place("Drawing"), before);

    // The code panel: valid text redraws, a mistake names its line and blocks submission.
    await press("Code");
    await js(`(() => { const t = document.querySelector(".lh-model__code textarea"); t.focus(); t.setSelectionRange(t.value.length, t.value.length); })()`);
    await type("class Square {"); await key("Enter"); await type("- side: double");
    assert.equal((await last()).status, "unready");
    assert.match(await status(), /Square is missing its closing/);
    await key("Enter"); await type("}");
    assert.equal((await last()).status, "ready", await status());
    assert.equal(await js(`document.querySelectorAll('[data-entity="Square"]').length`), 1);
    assert.equal(await js("window.__submits"), 0, "Enter in the code adds a line");
    assert.match(await source(), /\n  - side: double\n\}$/, "the closing brace steps back");
    // No text is cut: every row fits its box.
    assert.equal(await js(`[...document.querySelectorAll(".lh-model__text, .lh-model__type, .lh-model__name")].filter(e => e.scrollWidth > e.clientWidth + 1).length`), 0);
    await shot("uml-code");
    await key("Escape"); await key("Escape"); await key("Enter");
    assert.equal(await js("window.__submits"), 1, "Enter on the canvas submits through the host");
    await call("__setActive", false); await settle();
    assert.equal(await js(`document.querySelector(".lh-model__code textarea").readOnly`), true);
  }

  if (scenario === "database") {
    const payload = payloadOf("database", DB_REF);
    await call("__edit", payload); await settle();
    assert.equal(await js(`document.querySelector(".lh-model__code").hidden`), false, "the DBML code starts open, as in dbdiagram");
    // One table typed as DBML…
    await click(".lh-model__code textarea");
    await type("Table customers {"); await key("Enter"); await type("id integer [pk]"); await key("Enter"); await type("name varchar [not null]"); await key("Enter"); await type("}");
    assert.equal((await last()).status, "ready", await status());
    // …and one built on the canvas.
    await press("+ Table"); await type("orders"); await key("Tab"); await type("customer_id integer"); await key("Enter"); await key("Escape");
    await click(row("orders", "columns:1")); await press("Not null");
    assert.match(await source(), /customer_id integer \[not null\]/);
    await press("Fit");
    // Dragging from the key's dot finds out the cardinality by itself.
    await drag(`${row("customers", "columns:0")} .is-right`, row("orders", "columns:1"));
    assert.match(await source(), /Ref: customers\.id < orders\.customer_id/);
    assert.equal((await grade({ input: { payload }, answer: (await last()).value, signal })).status, "matches");
    await key("Escape"); await press("Arrange"); await shot("database-editor");
    // The relation tool, on the header, which stands for the key.
    await key("Z", ["control"]); await key("Z", ["control"]);
    assert.ok(!/Ref/.test(await source()));
    await press("Many to one"); await click(row("orders", "columns:1")); await click(head("customers"));
    assert.match(await source(), /Ref: orders\.customer_id > customers\.id/);
    // Renaming a column on the canvas follows into the relation.
    await click(row("orders", "columns:1"), 2); await key("A", ["control"]); await type("buyer_id integer [not null]"); await key("Enter");
    assert.match(await source(), /Ref: orders\.buyer_id > customers\.id/);
    // Typing a longer table name keeps the box where it was.
    const where = async (name) => (await last()).value.layout.find(l => l.name === name);
    const spot = await where("customers");
    await js(`(() => { const t = document.querySelector(".lh-model__code textarea"); const i = t.value.indexOf("customers {") + 9; t.focus(); t.setSelectionRange(i, i); })()`);
    await type("_x");
    assert.match(await status(), /There is no table "customers"/);
    assert.equal((await last()).status, "unready");
    await js(`(() => { const t = document.querySelector(".lh-model__code textarea"); const i = t.value.indexOf("customers.id") + 9; t.setSelectionRange(i, i); })()`);
    await type("_x");
    const moved = await where("customers_x");
    assert.deepEqual({ x: moved.x, y: moved.y }, { x: spot.x, y: spot.y });
    // The wheel zooms and never scrolls the page.
    const zoom = await js(`document.querySelector(".lh-model__zoom").children[1].textContent`);
    page.sendInputEvent({ type: "mouseWheel", ...(await at(".lh-model__viewport")), deltaX: 0, deltaY: 120 }); await wait(80);
    assert.notEqual(await js(`document.querySelector(".lh-model__zoom").children[1].textContent`), zoom);
    assert.equal(await js("window.scrollY"), 0);
    // A saved draft comes back as it was, and a starter is where a new answer begins.
    const draft = await last();
    await call("__edit", payload, draft); await settle();
    assert.deepEqual((await last()).value, draft.value);
    await call("__edit", payloadOf("database", DB_REF, { starter: "Table products {\n  id int [pk]\n}" })); await settle();
    assert.equal(await js(`document.querySelectorAll('[data-entity="products"]').length`), 1);
    // Narrow cards stack the code above the diagram.
    await js(`document.getElementById("host").style.width = "420px"`); await settle();
    assert.equal(await js(`getComputedStyle(document.querySelector(".lh-model__body")).flexDirection`), "column");
  }

  if (scenario === "views") {
    const answer = { source: UML_REF.replace("Shape <|-- Circle\n", "").replace("- radius: double", "- radius: String"), layout: [] };
    const payload = payloadOf("uml", UML_REF);
    const grading = { result: JSON.parse(JSON.stringify(await grade({ input: { payload }, answer, signal }))) };
    await call("__answered", payload, answer, grading); await settle();
    assert.match(await js(`document.querySelector("#header .mock-badge").textContent`), /^Differs from the reference · \d+\/\d+$/);
    assert.equal(await js(`document.querySelectorAll(".lh-model__box").length`), 4);
    assert.equal(await js(`document.querySelector(".lh-model__bar .is-add").offsetParent`), null, "a saved answer has no editing tools");
    assert.equal(await js(`document.querySelectorAll('[aria-label="Reference diagram"]').length`), 0, "the reference waits for a click");
    await press("Check details"); assert.match(await js(`document.querySelector("#footer").textContent`), /Missing relation: Circle extends Shape/);
    await press("Reference diagram"); assert.equal(await js(`document.querySelectorAll('[aria-label="Reference diagram"] .lh-model__box').length`), 4);
    await press("Model solution"); assert.match(await js(`document.querySelector("#footer").textContent`), /Because\./);
    await shot("answered");
    // An open practice problem shows how much matches, never what is missing.
    const processing = { result: JSON.parse(JSON.stringify(await process_({ input: { payload }, submission: answer, signal }))) };
    await call("__submitted", payload, answer, processing); await settle();
    await press("Check details");
    const text = await js(`document.body.textContent`);
    assert.match(text, /Relations 2\/3/);
    assert.ok(!/extends Shape|Reference diagram|Because/.test(text), "practice must not leak the reference");
    // Probing only measures: the solution stays hidden there too.
    await call("__answered", payload, answer, grading, "probe"); await settle();
    await press("Check details");
    const probed = await js(`document.body.textContent`);
    assert.match(probed, /only finds out where to start/);
    assert.ok(!/extends Shape|Reference diagram|Because/.test(probed), "probing must not show the reference");
    await call("__answered", payload, answer, { error: "boom" }); await settle();
    assert.match(await js(`document.querySelector("#header").textContent`), /Could not check diagram/);

    // A larger database, in the light theme, laid out by itself without overlaps.
    await js(`document.documentElement.classList.add("light")`);
    const shop = `Table customers [headercolor: #1E8E5A] {\n id int [pk, increment]\n name varchar(80) [not null]\n email varchar [unique]\n}\nTable orders {\n id int [pk]\n customer_id int [not null]\n status status\n created_at timestamp\n}\nTable order_lines {\n order_id int\n product_id int\n quantity int [not null]\n indexes {\n (order_id, product_id) [pk]\n }\n}\nTable products {\n id int [pk]\n name varchar\n category_id int\n}\nTable categories {\n id int [pk]\n parent_id int\n}\nEnum status {\n open\n paid\n}\nRef: orders.customer_id > customers.id\nRef: order_lines.order_id > orders.id\nRef: order_lines.product_id > products.id\nRef: products.category_id > categories.id\nRef: categories.parent_id > categories.id`;
    await call("__answered", payloadOf("database", shop), { source: shop, layout: [] }); await settle();
    const overlaps = await js(`(() => { const r = [...document.querySelectorAll(".lh-model__box")].map(b => b.getBoundingClientRect()); let n = 0; r.forEach((a, i) => r.slice(i + 1).forEach(b => { if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) n++; })); return r.length * 100 + n; })()`);
    assert.equal(overlaps, 600);
    assert.equal(await js(`document.querySelectorAll(".lh-model__edge").length`), 5);
    assert.equal(await js(`[...document.querySelectorAll(".lh-model__text, .lh-model__type, .lh-model__name")].filter(e => e.scrollWidth > e.clientWidth + 1).length`), 0);
    await shot("database-view-light");
    await call("__settings"); await wait(150);
    assert.match(await js(`document.querySelector(".lh-model-settings").textContent`), /0\.2\.0/);
  }

  assert.equal(await call("__teardown"), 0, "nothing is left behind");
  assert.deepEqual(errors, []);
  console.log(`${scenario}: passed`);
  app.exit(0);
}).catch(error => { console.error(`${scenario}: FAILED\n`, error); app.exit(1); });
