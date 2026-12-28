import { entityNames, formatSource, parseSource, type Answer, type Point } from "../model/diagram.ts";
import { CLASS_KINDS, RELATION_KINDS, SourceError, type ClassKind, type Column, type DbDiagram, type Diagram, type Member, type Notation, type Ref, type RefType, type RelationKind, type UmlRelation, type Visibility } from "../model/types.ts";
import { createCodePanel } from "./code.ts";
import { deleteEntity, deleteRow, freshName, listOf, renameEntity, rowText, setRow } from "./edits.ts";
import { autoLayout, badges, boxesOf, freeSpot, labelPoint, ROW, roundedPath, routes, snap, type Anchor, type Box, type Rect, type Row, type Section } from "./geometry.ts";

export type CanvasOptions = {
  notation: Notation;
  answer: Answer;
  editable: boolean;
  label: string;
  /** Show the code panel from the start. */
  codeOpen?: boolean;
  onChange?: (state: { answer: Answer; ready: boolean }) => void;
};
export type ModelCanvas = {
  readonly root: HTMLElement;
  /** The current answer, and whether it can be submitted. */
  state(): { answer: Answer; ready: boolean };
  setAnswer(answer: Answer): void;
  setEditable(editable: boolean): void;
  focus(): void;
  /** Host-routed keys. True when the canvas used the key. */
  key(key: string): boolean;
  dispose(): void;
};

type Selection = { kind: "entity"; name: string } | { kind: "row"; name: string; section: Section; index: number } | { kind: "relation"; index: number } | null;
/** One end of a relation being drawn: a class, or a table's column. */
type End = { name: string; column?: string };
type Tool = { kind: RelationKind | RefType; from?: End; once: boolean } | null;
type Snapshot = { diagram: Diagram; source: string; positions: Map<string, Point> };
type Editing = { target: { kind: "name"; name: string } | { kind: "row"; name: string; section: Section; index: number }; input: HTMLInputElement; original: string };

const MIN_ZOOM = 0.2, MAX_ZOOM = 3, MIN_VIEW = 220, MAX_VIEW = 1400;
const SVG = "http://www.w3.org/2000/svg";
const COLORS = ["", "#316896", "#1E8E5A", "#8E44AD", "#C0392B", "#B9770E", "#4A5568"];
const KIND_NAME: Record<ClassKind, string> = { class: "Class", abstract: "Abstract class", interface: "Interface", enum: "Enum" };
const RELATION_HINT: Record<RelationKind, string> = {
  association: "Association: click one class, then the other.",
  aggregation: "Aggregation (◇): click the whole, then its part.",
  composition: "Composition (◆): click the whole, then its part.",
  inheritance: "Inheritance: click the subclass, then its superclass.",
  realization: "Realization: click the class, then the interface it implements.",
  dependency: "Dependency: click the class that uses, then the one it uses.",
};
const REF_NAME: Record<RefType, string> = { ">": "Many to one", "<": "One to many", "-": "One to one", "<>": "Many to many" };
const REF_HINT: Record<RefType, string> = {
  ">": "Many to one: click the foreign key column, then the column it references.",
  "<": "One to many: click the referenced column, then the foreign key column.",
  "-": "One to one: click one column, then the other.",
  "<>": "Many to many: click one column, then the other.",
};
const MULTIPLICITIES = ["1", "0..1", "0..*", "1..*"];
const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export function createModelCanvas(container: HTMLElement, options: CanvasOptions): ModelCanvas {
  const doc = container.ownerDocument;
  const { notation } = options;
  const uml = notation === "uml";
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const svgEl = (tag: string, attrs: Record<string, string | number> = {}, text?: string): SVGElement => {
    const node = doc.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (label: string, title: string, onClick: () => void, className = "") => {
    const b = el("button", `lh-model__button ${className}`.trim(), label);
    b.type = "button";
    b.title = title;
    b.addEventListener("click", event => { event.preventDefault(); if (!disposed) onClick(); });
    return b;
  };

  // ---- state ------------------------------------------------------------------
  let diagram: Diagram = uml ? { notation: "uml", classes: [], relations: [] } : { notation: "database", tables: [], enums: [], refs: [] };
  let source = "";
  let codeError: string | null = null;
  let positions = new Map<string, Point>();
  let editable = options.editable;
  let selection: Selection = null;
  let tool: Tool = null;
  let editing: Editing | null = null;
  let boxes = new Map<string, Box>();
  const undoStack: Snapshot[] = [], redoStack: Snapshot[] = [];
  let lastTyped = 0;
  let zoom = 1, panX = 0, panY = 0, fitted = false;
  let codeOpen = options.codeOpen ?? false;
  let disposed = false;

  // ---- DOM --------------------------------------------------------------------
  const root = el("div", `lh-model is-${notation}`);
  const bar = el("div", "lh-model__bar");
  const addTools = el("div", "lh-model__scroll");
  const relationBar = el("div", "lh-model__bar is-relations");
  const relationTools = el("div", "lh-model__scroll");
  relationBar.append(relationTools);
  const editTools = el("div", "lh-model__group");
  bar.append(addTools, editTools);
  const adders = uml ? CLASS_KINDS.map(kind => button(`+ ${KIND_NAME[kind]}`, `Add ${kind === "class" ? "a class" : kind === "enum" ? "an enum" : kind === "abstract" ? "an abstract class" : "an interface"}`, () => addClass(kind), "is-add"))
    : [button("+ Table", "Add a table", () => addTable(), "is-add"), button("+ Enum", "Add an enum type", () => addEnum(), "is-add")];
  const toolButtons = new Map<string, HTMLButtonElement>();
  const relationKinds: readonly (RelationKind | RefType)[] = uml ? RELATION_KINDS : [">", "-", "<>"];
  for (const kind of relationKinds) {
    const hint = uml ? RELATION_HINT[kind as RelationKind] : REF_HINT[kind as RefType];
    const b = button("", hint, () => arm(tool?.kind === kind ? null : { kind, once: true }), "is-tool");
    b.append(toolIcon(kind), doc.createTextNode(uml ? capital(kind) : REF_NAME[kind as RefType]));
    b.setAttribute("aria-pressed", "false");
    toolButtons.set(kind, b);
  }
  addTools.append(...adders);
  relationTools.append(...toolButtons.values());
  const undoButton = button("Undo", "Undo (Ctrl/Cmd+Z)", () => undo());
  const redoButton = button("Redo", "Redo (Ctrl/Cmd+Shift+Z)", () => redo());
  const codeButton = button("Code", uml ? "Show or hide the PlantUML code" : "Show or hide the DBML code", () => { closeEditing(); codeOpen = !codeOpen; renderBars(); fit(); if (codeOpen) code.input.focus({ preventScroll: true }); }, "is-toggle");
  editTools.append(undoButton, redoButton, codeButton);

  const body = el("div", "lh-model__body");
  const code = createCodePanel(doc, notation, text => typed(text));
  const viewport = el("div", "lh-model__viewport");
  viewport.tabIndex = 0;
  viewport.setAttribute("role", "application");
  viewport.setAttribute("aria-label", options.label);
  const world = el("div", "lh-model__world");
  // The lines zoom with an SVG transform of their own: under a CSS transform on a
  // parent, Chromium keeps painting SVG text at the previous scale.
  const canvas = svgEl("svg", { class: "lh-model__lines" });
  const lines = svgEl("g");
  canvas.append(lines);
  const nodes = el("div", "lh-model__nodes");
  const overlay = el("div", "lh-model__overlay");
  const temp = svgEl("path", { class: "lh-model__temp" });
  world.append(nodes, overlay);
  const empty = el("div", "lh-model__empty", uml ? "Add a class above, or write PlantUML in the code panel." : "Add a table above, or write DBML in the code panel.");
  const zoomGroup = el("div", "lh-model__zoom");
  const zoomLabel = button("100%", "Reset zoom to 100%", () => zoomBy(1 / zoom));
  zoomGroup.append(button("−", "Zoom out (mouse wheel, or −)", () => zoomBy(1 / 1.25)), zoomLabel, button("+", "Zoom in (mouse wheel, or +)", () => zoomBy(1.25)), button("Fit", "Fit the diagram in view (0)", () => fit()), button("Arrange", "Place every box automatically", () => arrange()));
  const props = el("div", "lh-model__props");
  viewport.append(canvas, world, empty, zoomGroup, props);
  body.append(code.root, viewport);
  const grip = el("div", "lh-model__grip");
  grip.title = "Drag to make the diagram taller or shorter";
  grip.tabIndex = 0;
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "horizontal");
  grip.setAttribute("aria-label", "Resize the diagram");
  const status = el("div", "lh-model__status");
  status.setAttribute("aria-live", "polite");
  root.append(bar, relationBar, body, grip, status);
  container.append(root);

  const say = (text: string, warn = false) => { status.textContent = text; status.title = text; status.classList.toggle("is-warning", warn); };
  const hint = () => {
    if (codeError) { say(codeError, true); return; }
    if (tool) { say(uml ? RELATION_HINT[tool.kind as RelationKind] : REF_HINT[tool.kind as RefType]); return; }
    say(!editable ? "Drag the background to pan; the wheel zooms." : uml
      ? "Double-click a name or a row to edit it. Drag boxes to move them. Choose a relation above, then click two classes."
      : "Double-click a name or a row to edit it. Drag from a column's dot to another column to relate them.");
  };

  // ---- model ------------------------------------------------------------------
  const answer = (): Answer => ({ source, layout: entityNames(diagram).flatMap(name => { const p = positions.get(name); return p ? [{ name, x: p.x, y: p.y }] : []; }) });
  const state = () => ({ answer: answer(), ready: !codeError && entityNames(diagram).length > 0 });
  const publish = () => options.onChange?.(state());
  const snapshot = (): Snapshot => ({ diagram, source, positions: new Map(positions) });
  const remember = () => { undoStack.push(snapshot()); if (undoStack.length > 100) undoStack.shift(); redoStack.length = 0; };

  /** Give every box a place: all of them when none has one, otherwise only the new ones. */
  function place(): void {
    boxes = new Map(boxesOf(diagram).map(b => [b.name, b]));
    const missing = [...boxes.values()].filter(b => !positions.has(b.name));
    if (missing.length && missing.length === boxes.size) { positions = autoLayout(diagram); fitted = false; }
    else for (const b of missing) positions.set(b.name, freeSpot(rectList(), b, centre()));
    for (const name of [...positions.keys()]) if (!boxes.has(name)) positions.delete(name);
  }
  const rectOf = (name: string): Rect | undefined => { const p = positions.get(name), b = boxes.get(name); return p && b ? { ...p, w: b.w, h: b.h } : undefined; };
  const rectList = () => [...boxes.keys()].flatMap(name => { const r = rectOf(name); return r ? [r] : []; });

  function load(next: Answer): void {
    source = next.source;
    positions = new Map(next.layout.map(p => [p.name, { x: p.x, y: p.y }]));
    readCode();
    place();
    selection = null;
  }
  /** Read `source`; on a mistake the last good diagram stays on screen. */
  function readCode(): boolean {
    try { diagram = parseSource(notation, source); codeError = null; code.setError(null); return true; }
    catch (error) { codeError = (error as Error).message; code.setError(error instanceof SourceError ? error.line : null); return false; }
  }
  /** The learner typed in the code panel. */
  function typed(text: string): void {
    if (disposed || !editable) return;
    const now = Date.now();
    if (now - lastTyped > 1500) remember();
    lastTyped = now;
    const before = entityNames(diagram);
    source = text;
    stopEditing();
    if (readCode()) {
      // Typing a longer name renames the box in place instead of making it jump.
      const after = entityNames(diagram);
      if (before.length === after.length) before.forEach((name, i) => {
        const p = positions.get(name);
        if (name !== after[i] && p && !after.includes(name) && !positions.has(after[i]!)) positions.set(after[i]!, p);
      });
      place();
      keepSelection();
    }
    publish();
    render();
    hint();
  }
  /** Change the diagram from the canvas; the code is written again to match. */
  function change(fn: (draft: Diagram) => void, message?: string): boolean {
    if (!editable || disposed) return false;
    if (codeError) { say(`Fix the code first. ${codeError}`, true); return false; }
    const draft = structuredClone(diagram);
    try { fn(draft); parseSource(notation, formatSource(draft)); } catch (error) { say((error as Error).message, true); return false; }
    remember();
    lastTyped = 0;
    diagram = draft;
    source = formatSource(draft);
    place();
    keepSelection();
    publish();
    render();
    if (message) say(message); else hint();
    return true;
  }
  function restore(from: Snapshot[], to: Snapshot[]): void {
    const s = from.pop();
    if (!s || !editable) { if (s) from.push(s); return; }
    to.push(snapshot());
    source = s.source; diagram = s.diagram; positions = new Map(s.positions);
    lastTyped = 0;
    stopEditing();
    readCode();
    place();
    keepSelection();
    publish();
    render();
    hint();
  }
  const undo = () => restore(undoStack, redoStack);
  const redo = () => restore(redoStack, undoStack);
  function keepSelection(): void {
    if (!selection) return;
    if (selection.kind === "relation") { if (selection.index >= relationCount()) selection = null; return; }
    if (!boxes.has(selection.name) || (selection.kind === "row" && !listOf(diagram, selection.name, selection.section)?.[selection.index])) selection = null;
  }
  const relationCount = () => diagram.notation === "uml" ? diagram.relations.length : diagram.refs.length;

  function addEntity(name: string, fn: (d: Diagram) => void): void {
    closeEditing();
    if (!change(d => { fn(d); })) return;
    selection = { kind: "entity", name };
    reveal(name);
    render();
    startEditing({ kind: "name", name });
  }
  function addClass(kind: ClassKind): void {
    const name = freshName(diagram, kind === "interface" ? "Interface" : kind === "enum" ? "Enum" : "Class");
    addEntity(name, d => { if (d.notation === "uml") d.classes.push({ name, kind, attributes: [], methods: [], literals: [] }); });
  }
  function addTable(): void {
    const name = freshName(diagram, "table");
    addEntity(name, d => { if (d.notation === "database") d.tables.push({ name, columns: [{ name: "id", type: "integer", pk: true }], indexes: [] }); });
  }
  function addEnum(): void {
    const name = freshName(diagram, "enum");
    addEntity(name, d => { if (d.notation === "database") d.enums.push({ name, values: [] }); });
  }
  function deleteSelection(): void {
    const s = selection;
    if (!s) return;
    stopEditing();
    if (s.kind === "entity") change(d => deleteEntity(d, s.name), `Deleted ${s.name}. Undo brings it back.`);
    else if (s.kind === "row") change(d => deleteRow(d, s.name, s.section, s.index));
    else change(d => { (d.notation === "uml" ? d.relations as unknown[] : d.refs).splice(s.index, 1); }, "Deleted the relation.");
    viewport.focus({ preventScroll: true });
  }
  function moveRow(by: number): void {
    const s = selection;
    if (s?.kind !== "row") return;
    const to = s.index + by;
    if (to < 0 || to >= (listOf(diagram, s.name, s.section)?.length ?? 0)) return;
    if (change(d => { const list = listOf(d, s.name, s.section) as unknown[]; list.splice(to, 0, ...list.splice(s.index, 1)); })) { selection = { ...s, index: to }; render(); }
  }

  // ---- relations ----------------------------------------------------------------
  function arm(next: Tool): void {
    if (next && !editable) return;
    closeEditing();
    tool = next;
    if (next) selection = null;
    temp.removeAttribute("d");
    render();
    hint();
  }
  /** A table's header stands for its primary key when that is one column. */
  function endAt(target: Element | null): End | string | null {
    const name = target?.closest<HTMLElement>("[data-entity]")?.dataset.entity;
    if (!name) return null;
    if (diagram.notation === "uml") return { name };
    const table = diagram.tables.find(t => t.name === name);
    if (!table) return "Relations join tables, not enums.";
    const row = target!.closest<HTMLElement>("[data-row]")?.dataset.row;
    if (row) return { name, column: table.columns[Number(row.split(":")[1])]!.name };
    const pk = table.columns.filter(c => c.pk);
    return pk.length === 1 ? { name, column: pk[0]!.name } : `Click a column of ${name}.`;
  }
  function connect(a: End, b: End, kind: RelationKind | RefType): void {
    tool = null;
    temp.removeAttribute("d");
    if (diagram.notation === "uml") {
      const relation: UmlRelation = { kind: kind as RelationKind, from: a.name, to: b.name };
      if (a.name === b.name && (kind === "inheritance" || kind === "realization")) { render(); say("A class cannot inherit from itself.", true); return; }
      if (change(d => { if (d.notation === "uml") d.relations.push(relation); }, "Set its multiplicities and label below.")) selection = { kind: "relation", index: relationCount() - 1 };
    } else {
      if (a.name === b.name && a.column === b.column) { render(); say("A column cannot reference itself.", true); return; }
      const ref: Ref = { from: { table: a.name, columns: [a.column!] }, to: { table: b.name, columns: [b.column!] }, type: kind as RefType };
      const same = (r: Ref) => { const k = (e: Ref["from"]) => `${e.table}.${e.columns}`; return (k(r.from) === k(ref.from) && k(r.to) === k(ref.to)) || (k(r.from) === k(ref.to) && k(r.to) === k(ref.from)); };
      if (diagram.refs.some(same)) { render(); say("These columns are already related.", true); return; }
      if (change(d => { if (d.notation === "database") d.refs.push(ref); })) selection = { kind: "relation", index: relationCount() - 1 };
    }
    render();
  }
  /** Dragging between columns: the key is the "one" side. */
  function inferRef(a: End, b: End): RefType {
    const key = (e: End) => { const t = (diagram as DbDiagram).tables.find(x => x.name === e.name)!; const c = t.columns.find(x => x.name === e.column)!; return !!c.unique || (!!c.pk && t.columns.filter(x => x.pk).length === 1); };
    return key(a) ? (key(b) ? "-" : "<") : ">";
  }

  // ---- editing text on the canvas -------------------------------------------------
  function startEditing(target: Editing["target"]): void {
    if (!editable) return;
    if (codeError) { hint(); return; }
    closeEditing();
    const box = boxes.get(target.name), at = positions.get(target.name);
    if (!box || !at) return;
    const input = el("input", "lh-model__inline");
    input.type = "text";
    input.spellcheck = false;
    let y = 4, h = box.head - 8;
    if (target.kind === "row") {
      const rows = box.rows.filter(r => r.section === target.section);
      const divider = { attributes: 0, literals: 0, columns: -1, values: -1, methods: box.dividers.length - 1 }[target.section];
      y = rows[target.index]?.y ?? (rows.length ? rows.at(-1)!.y + ROW : divider >= 0 ? box.dividers[divider]! + 2 : box.head);
      h = ROW;
    }
    input.value = target.kind === "name" ? nameText(target.name) : rowText(diagram, target.name, target.section, target.index);
    input.setAttribute("aria-label", target.kind === "name" ? `Name of ${target.name}` : `Row of ${target.name}`);
    input.placeholder = target.kind === "name" ? "" : { attributes: "- name: Type", methods: "+ name(param: Type): Type", literals: "VALUE", columns: "name type [not null]", values: "value" }[target.section];
    const w = Math.max(box.w, target.kind === "row" ? 240 : 0);
    Object.assign(input.style, { left: `${at.x}px`, top: `${at.y + y}px`, width: `${w}px`, height: `${h}px` });
    editing = { target, input, original: input.value };
    overlay.replaceChildren(input);
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      // The host routes these keys through key(); this is for hosts that leave them alone.
      if (event.defaultPrevented || event.isComposing || !["Enter", "Escape", "Tab"].includes(event.key)) return;
      event.preventDefault();
      inlineKey(event.key);
    });
    input.addEventListener("blur", () => { if (editing?.input === input) closeEditing(); });
    reveal(target.name);
    input.focus({ preventScroll: true });
    input.select();
  }
  const nameText = (name: string) => { const c = diagram.notation === "uml" ? diagram.classes.find(x => x.name === name) : undefined; return c?.generics ? `${name}<${c.generics}>` : name; };
  function stopEditing(): void { if (editing) { editing = null; overlay.replaceChildren(); } }
  /** Save what is being typed. False when it can't be read, which leaves the field open. */
  function commitEditing(): boolean {
    if (!editing) return true;
    const { target, input, original } = editing;
    const text = input.value.trim();
    if (text === original.trim() && (text || target.kind === "name")) { stopEditing(); return true; }
    if (target.kind === "row" && !text) {
      stopEditing();
      if (original) change(d => deleteRow(d, target.name, target.section, target.index));
      return true;
    }
    let landed: Selection = null;
    const from = positions.get(target.name);
    const ok = change(d => {
      if (target.kind === "name") {
        const name = renameEntity(d, target.name, text);
        if (from && name !== target.name) positions.set(name, from);
        landed = { kind: "entity", name };
      } else landed = { kind: "row", name: target.name, ...setRow(d, target.name, target.section, target.index, text) };
    });
    if (!ok) { input.classList.add("is-invalid"); return false; }
    stopEditing();
    selection = landed;
    render();
    return true;
  }
  /** Leaving the field: save it when it can be read, otherwise drop it and say why. */
  function closeEditing(): void {
    if (!editing) return;
    if (commitEditing()) return;
    const why = status.textContent;
    stopEditing();
    say(`Not saved: ${why}`, true);
  }
  function inlineKey(key: string): void {
    const current = editing;
    if (!current) return;
    if (key === "Escape") { stopEditing(); viewport.focus({ preventScroll: true }); hint(); return; }
    const { target, input } = current;
    const blank = !input.value.trim();
    if (!commitEditing()) { input.focus(); return; }
    const name = selection && selection.kind !== "relation" ? selection.name : target.name;
    viewport.focus({ preventScroll: true });
    // Enter goes on to the next new row, Tab to the next compartment; an empty row ends the list.
    const sections = sectionsOf(name);
    const section = target.kind === "row" ? (blank || selection?.kind !== "row" ? target.section : selection.section) : null;
    if (key === "Tab") { const next = sections[section ? sections.indexOf(section) + 1 : 0]; if (next) addRow(name, next); return; }
    if (target.kind === "name" || blank || !section) return;
    if (!current.original) addRow(name, section);
  }
  function sectionsOf(name: string): Section[] {
    if (diagram.notation === "uml") return diagram.classes.find(c => c.name === name)?.kind === "enum" ? ["literals"] : ["attributes", "methods"];
    return diagram.enums.some(e => e.name === name) ? ["values"] : ["columns"];
  }
  function addRow(name: string, section: Section): void {
    closeEditing();
    selection = { kind: "entity", name };
    render();
    startEditing({ kind: "row", name, section, index: listOf(diagram, name, section)?.length ?? 0 });
  }

  // ---- view -----------------------------------------------------------------------
  const centre = (): Point => ({ x: ((viewport.clientWidth || 640) / 2 - panX) / zoom, y: ((viewport.clientHeight || 400) / 2 - panY) / zoom });
  function applyView(): void {
    world.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    lines.setAttribute("transform", `translate(${panX} ${panY}) scale(${zoom})`);
    viewport.style.setProperty("--lh-grid", `${20 * zoom}px`);
    viewport.style.backgroundPosition = `${panX}px ${panY}px`;
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  }
  function zoomAt(next: number, sx: number, sy: number): void {
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    panX = sx - ((sx - panX) * z) / zoom;
    panY = sy - ((sy - panY) * z) / zoom;
    zoom = z;
    applyView();
  }
  const zoomBy = (factor: number) => zoomAt(zoom * factor, viewport.clientWidth / 2, viewport.clientHeight / 2);
  function fit(maxZoom = 1.25): void {
    const rects = rectList(), w = viewport.clientWidth, h = viewport.clientHeight;
    if (!w || !h) return;
    fitted = true;
    if (!rects.length) { zoom = 1; panX = panY = 0; applyView(); return; }
    const x0 = Math.min(...rects.map(r => r.x)) - 40, y0 = Math.min(...rects.map(r => r.y)) - 40;
    const x1 = Math.max(...rects.map(r => r.x + r.w)) + 40, y1 = Math.max(...rects.map(r => r.y + r.h)) + 40;
    // Room at the top for the zoom buttons.
    const top = h > 200 ? 30 : 0;
    zoom = Math.min(maxZoom, MAX_ZOOM, Math.max(MIN_ZOOM, Math.min(w / (x1 - x0), (h - top) / (y1 - y0))));
    panX = (w - (x0 + x1) * zoom) / 2;
    panY = (h + top - (y0 + y1) * zoom) / 2;
    applyView();
  }
  /** Pan just enough to see a box. */
  function reveal(name: string): void {
    const r = rectOf(name), w = viewport.clientWidth, h = viewport.clientHeight;
    if (!r || !w || !h) return;
    const left = r.x * zoom + panX, top = r.y * zoom + panY, right = left + Math.max(r.w, 240) * zoom, bottom = top + (r.h + ROW) * zoom;
    if (right > w - 10) panX -= right - w + 10;
    if (left < 10 || r.w * zoom > w) panX += 10 - Math.min(left, 10);
    if (bottom > h - 50) panY -= bottom - h + 50;
    if (r.y * zoom + panY < 10) panY = 10 - r.y * zoom;
    applyView();
  }
  function arrange(): void {
    closeEditing();
    if (editable) remember();
    positions = autoLayout(diagram);
    if (editable) publish();
    render();
    fit();
  }

  // ---- rendering --------------------------------------------------------------------
  function render(): void {
    if (disposed) return;
    empty.hidden = boxes.size > 0;
    nodes.replaceChildren(...[...boxes.values()].map(drawBox));
    drawLines();
    renderBars();
    renderProps();
    if (code.input.value !== source) code.set(source);
    if (!fitted) fit();
    applyView();
  }
  function renderBars(): void {
    root.classList.toggle("is-editable", editable);
    root.classList.toggle("is-code-open", codeOpen);
    root.classList.toggle("is-connecting", !!tool);
    addTools.hidden = relationBar.hidden = !editable;
    undoButton.hidden = redoButton.hidden = !editable;
    undoButton.disabled = !undoStack.length;
    redoButton.disabled = !redoStack.length;
    codeButton.classList.toggle("is-active", codeOpen);
    codeButton.setAttribute("aria-pressed", String(codeOpen));
    code.root.hidden = !codeOpen;
    code.setReadOnly(!editable);
    for (const [kind, b] of toolButtons) { b.classList.toggle("is-active", tool?.kind === kind); b.setAttribute("aria-pressed", String(tool?.kind === kind)); }
  }
  function drawBox(box: Box): HTMLElement {
    const p = positions.get(box.name)!;
    const node = el("div", "lh-model__box");
    node.dataset.entity = box.name;
    Object.assign(node.style, { left: `${p.x}px`, top: `${p.y}px`, width: `${box.w}px`, height: `${box.h}px` });
    if (selection?.kind === "entity" && selection.name === box.name) node.classList.add("is-selected");
    if (tool?.from?.name === box.name && !tool.from.column) node.classList.add("is-source");
    const head = el("div", "lh-model__head");
    head.style.height = `${box.head}px`;
    if (diagram.notation === "uml") {
      const c = diagram.classes.find(x => x.name === box.name)!;
      node.classList.add(`is-${c.kind}`);
      if (box.stereotype) head.append(el("span", "lh-model__stereotype", box.stereotype));
      head.append(el("span", "lh-model__name", nameText(c.name)));
    } else {
      const table = diagram.tables.find(t => t.name === box.name);
      if (table?.color) head.style.background = table.color;
      if (table?.note) head.title = table.note;
      node.classList.add(table ? "is-table" : "is-dbenum");
      head.append(el("span", "lh-model__name", box.name));
      if (!table) head.append(el("span", "lh-model__type", "enum"));
    }
    node.append(head);
    for (const y of box.dividers) { const line = el("div", "lh-model__rule"); line.style.top = `${y}px`; node.append(line); }
    for (const row of box.rows) node.append(drawRow(box, row));
    return node;
  }
  function drawRow(box: Box, row: Row): HTMLElement {
    const node = el("div", "lh-model__row");
    node.dataset.row = `${row.section}:${row.index}`;
    node.style.top = `${row.y}px`;
    if (selection?.kind === "row" && selection.name === box.name && selection.section === row.section && selection.index === row.index) node.classList.add("is-selected");
    if (tool?.from?.name === box.name && tool.from.column === row.text) node.classList.add("is-source");
    if (row.member?.static) node.classList.add("is-static");
    if (row.member?.abstract) node.classList.add("is-abstract");
    node.title = rowText(diagram, box.name, row.section, row.index);
    node.append(el("span", "lh-model__text", row.text));
    if (row.column) {
      if (row.column.pk) node.classList.add("is-pk");
      node.append(el("span", "lh-model__type", `${row.column.type ?? ""}${badges(row.column)}`));
      if (editable) for (const side of ["left", "right"]) { const dot = el("span", `lh-model__dot is-${side}`); dot.dataset.dot = side; node.append(dot); }
    }
    return node;
  }
  function drawLines(): void {
    const rects = new Map([...boxes.keys()].map(name => [name, rectOf(name)!]));
    const drawn = routes(diagram, rects, boxes).map((route, index) => {
      if (!route) return null;
      const g = svgEl("g", { class: `lh-model__edge${selection?.kind === "relation" && selection.index === index ? " is-selected" : ""}`, "data-relation": index });
      const d = roundedPath(route.points);
      g.append(svgEl("path", { class: "lh-model__hit", d }));
      const line = svgEl("path", { class: "lh-model__line", d });
      g.append(line);
      if (diagram.notation === "uml") {
        const r = diagram.relations[index]!;
        if (r.kind === "realization" || r.kind === "dependency") line.classList.add("is-dashed");
        const start = r.kind === "composition" ? "diamond is-filled" : r.kind === "aggregation" ? "diamond" : null;
        const finish = r.kind === "inheritance" || r.kind === "realization" ? "triangle" : r.kind === "dependency" || r.directed ? "arrow" : null;
        if (start) g.append(marker(route.a, start));
        if (finish) g.append(marker(route.b, finish));
        if (r.fromMult) g.append(endText(route.a, r.fromMult, start ? 20 : 0));
        if (r.toMult) g.append(endText(route.b, r.toMult, finish ? 14 : 0));
        if (r.label) { const p = labelPoint(route.points); g.append(svgEl("text", { class: "lh-model__label", x: p.x, y: p.y - 7, "text-anchor": "middle" }, r.label)); }
      } else {
        const { type } = diagram.refs[index]!;
        g.append(endBadge(route.a, type === "<" || type === "-" ? "1" : "*"), endBadge(route.b, type === ">" || type === "-" ? "1" : "*"));
      }
      return g;
    });
    lines.replaceChildren(...drawn.filter(g => g !== null), temp);
  }
  const ANGLE = { right: 0, bottom: 90, left: 180, top: 270 };
  function marker(at: Anchor, shape: string): SVGElement {
    const d = shape.startsWith("diamond") ? "M0 0 L10 -6 L20 0 L10 6 Z" : shape === "triangle" ? "M0 0 L14 -8 L14 8 Z" : "M11 -6 L0 0 L11 6";
    return svgEl("path", { class: `lh-model__marker is-${shape}`, d, transform: `translate(${at.x} ${at.y}) rotate(${ANGLE[at.side]})` });
  }
  function endText(at: Anchor, text: string, skip: number): SVGElement {
    const flat = at.side === "left" || at.side === "right", sign = at.side === "left" || at.side === "top" ? -1 : 1;
    return svgEl("text", { class: "lh-model__mult", x: flat ? at.x + sign * (skip + 6) : at.x + 7, y: flat ? at.y - 7 : at.y + sign * (skip + 10) + 4, "text-anchor": at.side === "left" ? "end" : "start" }, text);
  }
  function endBadge(at: Anchor, text: string): SVGElement {
    const g = svgEl("g", { class: "lh-model__end", transform: `translate(${at.x + (at.side === "left" ? -14 : 14)} ${at.y})` });
    g.append(svgEl("circle", { r: 7.5 }), svgEl("text", { "text-anchor": "middle", y: text === "*" ? 6 : 3.5 }, text));
    return g;
  }
  function toolIcon(kind: RelationKind | RefType): SVGElement {
    const svg = svgEl("svg", { class: "lh-model__icon", viewBox: "0 0 30 12", width: 30, height: 12, "aria-hidden": "true" });
    if (!uml) { svg.append(svgEl("path", { d: "M8 6 H22" }), svgEl("text", { x: 3, y: kind === "-" ? 9.5 : 12, "text-anchor": "middle" }, kind === "-" ? "1" : "*"), svgEl("text", { x: 27, y: kind === "<>" ? 12 : 9.5, "text-anchor": "middle" }, kind === "<>" ? "*" : "1")); return svg; }
    const dashed = kind === "realization" || kind === "dependency";
    svg.append(svgEl("path", { d: "M1 6 H29", ...(dashed ? { "stroke-dasharray": "4 3" } : {}) }));
    if (kind === "inheritance" || kind === "realization") svg.append(svgEl("path", { d: "M29 6 L20 1 V11 Z", class: "is-hollow" }));
    if (kind === "dependency") svg.append(svgEl("path", { d: "M23 2 L29 6 L23 10" }));
    if (kind === "aggregation" || kind === "composition") svg.append(svgEl("path", { d: "M1 6 L7 2 L13 6 L7 10 Z", class: kind === "composition" ? "is-solid" : "is-hollow" }));
    return svg;
  }

  // ---- properties of the selection -----------------------------------------------------
  function renderProps(): void {
    const s = editable && !codeError ? selection : null;
    props.hidden = !s;
    if (!s) { props.replaceChildren(); return; }
    const items: HTMLElement[] = [];
    const title = (text: string) => items.push(el("span", "lh-model__props-title", text));
    const field = (label: string, control: HTMLElement) => { const f = el("label", "lh-model__field"); f.append(el("span", "", label), control); items.push(f); };
    const select = <T extends string>(label: string, choices: readonly (readonly [T, string])[], value: T, onPick: (v: T) => void) => {
      const node = el("select");
      for (const [v, text] of choices) { const o = el("option", "", text); o.value = v; o.selected = v === value; node.append(o); }
      node.addEventListener("change", () => onPick(node.value as T));
      field(label, node);
    };
    const toggle = (label: string, titleText: string, on: boolean, set: (on: boolean) => void) => { const b = button(label, titleText, () => set(!on), on ? "is-active" : ""); b.setAttribute("aria-pressed", String(on)); items.push(b); };
    const text = (label: string, value: string, set: (v: string) => void, choices?: string[]) => {
      const node = el("input", choices ? "is-short" : "");
      node.type = "text";
      node.value = value;
      if (choices) { const list = el("datalist"); list.id = `lh-model-${crypto.randomUUID()}`; for (const c of choices) { const o = el("option"); o.value = c; list.append(o); } node.setAttribute("list", list.id); items.push(list); }
      node.addEventListener("change", () => set(node.value.replace(/["\n]/g, "").trim()));
      field(label, node);
    };
    const remove = () => items.push(button("Delete", "Delete (Delete key)", () => deleteSelection(), "is-danger"));

    if (s.kind === "relation") {
      if (diagram.notation === "uml") {
        const r = diagram.relations[s.index]!;
        const edit = (fn: (r: UmlRelation) => void) => change(d => { if (d.notation === "uml") fn(d.relations[s.index]!); });
        const mult = (key: "fromMult" | "toMult") => (v: string) => edit(x => { if (v) x[key] = v; else delete x[key]; });
        select("Type", RELATION_KINDS.map(k => [k, capital(k)] as const), r.kind, kind => edit(x => { x.kind = kind; if (kind !== "association") delete x.directed; }));
        if (r.kind !== "inheritance" && r.kind !== "realization") {
          text(r.from, r.fromMult ?? "", mult("fromMult"), MULTIPLICITIES);
          text(r.to, r.toMult ?? "", mult("toMult"), MULTIPLICITIES);
          text("Label", r.label ?? "", v => edit(x => { if (v) x.label = v; else delete x.label; }));
        } else title(`${r.from} → ${r.to}`);
        if (r.kind === "association") toggle("Arrow", `Navigable from ${r.from} to ${r.to}`, !!r.directed, on => edit(x => { if (on) x.directed = true; else delete x.directed; }));
        items.push(button("⇄ Swap", "Swap its direction", () => edit(x => {
          [x.from, x.to] = [x.to, x.from];
          const { fromMult, toMult } = x;
          delete x.fromMult; delete x.toMult;
          if (toMult) x.fromMult = toMult;
          if (fromMult) x.toMult = fromMult;
        })));
      } else {
        const r = diagram.refs[s.index]!;
        const end = (e: Ref["from"]) => `${e.table}.${e.columns.join("+")}`;
        title(end(r.from));
        select("", (Object.keys(REF_NAME) as RefType[]).map(k => [k, REF_NAME[k]] as const), r.type, type => change(d => { if (d.notation === "database") d.refs[s.index]!.type = type; }));
        title(end(r.to));
      }
      remove();
    } else if (s.kind === "entity") {
      title(s.name);
      const add = (label: string, section: Section) => items.push(button(label, `${label.slice(2)}: Enter adds another, Escape ends`, () => addRow(s.name, section)));
      if (diagram.notation === "uml") {
        const c = diagram.classes.find(x => x.name === s.name)!;
        select("", CLASS_KINDS.map(k => [k, KIND_NAME[k]] as const), c.kind, kind => change(d => {
          if (d.notation !== "uml") return;
          const x = d.classes.find(y => y.name === s.name)!;
          // Between an enum and the rest, plain names carry over as literals or attributes.
          if (kind === "enum" && x.kind !== "enum") { x.literals = x.attributes.filter(a => !a.type).map(a => a.name); x.attributes = x.attributes.filter(a => a.type); }
          if (kind !== "enum" && x.kind === "enum") { x.attributes.unshift(...x.literals.map((name): Member => ({ name }))); x.literals = []; }
          x.kind = kind;
        }));
        if (c.kind === "enum") add("+ Value", "literals"); else { add("+ Attribute", "attributes"); add("+ Method", "methods"); }
      } else {
        const table = diagram.tables.find(t => t.name === s.name);
        add(table ? "+ Column" : "+ Value", table ? "columns" : "values");
        if (table) {
          const swatches = el("span", "lh-model__swatches");
          for (const color of COLORS) {
            const b = button("", color ? `Header colour ${color}` : "Default header colour", () => change(d => { if (d.notation !== "database") return; const t = d.tables.find(x => x.name === s.name)!; if (color) t.color = color; else delete t.color; }), "is-swatch");
            b.setAttribute("aria-label", b.title);
            if (color) b.style.background = color;
            if ((table.color ?? "").toLowerCase() === color.toLowerCase()) b.classList.add("is-active");
            swatches.append(b);
          }
          items.push(swatches);
        }
      }
      items.push(button("Rename", "Rename (double-click the name)", () => startEditing({ kind: "name", name: s.name })));
      remove();
    } else {
      const item = listOf(diagram, s.name, s.section)![s.index]!;
      title(typeof item === "string" ? item : item.name);
      const edit = (fn: (item: Member & Column) => void) => change(d => fn(listOf(d, s.name, s.section)![s.index] as Member & Column));
      const flag = (key: "pk" | "notNull" | "unique" | "increment" | "static" | "abstract") => (on: boolean) => edit(x => { if (on) x[key] = true; else delete x[key]; });
      if (s.section === "columns") {
        const c = item as Column;
        toggle("PK", "Primary key (several columns make a composite key)", !!c.pk, flag("pk"));
        toggle("Not null", "The column must have a value", !!c.notNull, flag("notNull"));
        toggle("Unique", "No two rows share a value", !!c.unique, flag("unique"));
        toggle("Increment", "Numbered automatically", !!c.increment, flag("increment"));
      } else if (typeof item !== "string") {
        const m = item as Member;
        select("", [["", "no visibility"], ["+", "+ public"], ["-", "− private"], ["#", "# protected"], ["~", "~ package"]] as const, m.visibility ?? "", v => edit(x => { if (v) x.visibility = v as Visibility; else delete x.visibility; }));
        toggle("Static", "Belongs to the class (underlined)", !!m.static, flag("static"));
        if (s.section === "methods") toggle("Abstract", "Without a body (italic)", !!m.abstract, flag("abstract"));
      }
      items.push(button("↑", "Move up", () => moveRow(-1)), button("↓", "Move down", () => moveRow(1)), button("Edit", "Edit as text (double-click the row, or F2)", () => startEditing({ kind: "row", name: s.name, section: s.section, index: s.index })));
      remove();
    }
    props.replaceChildren(...items);
  }

  // ---- pointer ----------------------------------------------------------------------------
  type Drag = { pointer: number; sx: number; sy: number; moved: boolean } & ({ kind: "pan"; px: number; py: number } | { kind: "box"; name: string; at: Point; before: Snapshot } | { kind: "line"; from: End; start: Point; infer: boolean });
  let drag: Drag | null = null;
  let lastClick = { key: "", time: 0 };
  const local = (event: MouseEvent): Point => { const r = viewport.getBoundingClientRect(); return { x: event.clientX - r.left, y: event.clientY - r.top }; };
  const toWorld = (event: MouseEvent): Point => { const p = local(event); return { x: (p.x - panX) / zoom, y: (p.y - panY) / zoom }; };
  const under = (event: PointerEvent) => doc.elementFromPoint(event.clientX, event.clientY);

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target as Element;
    if (disposed || event.button !== 0 || drag || props.contains(target) || zoomGroup.contains(target) || overlay.contains(target)) return;
    event.preventDefault();
    closeEditing();
    viewport.focus({ preventScroll: true });
    // Saving the field above may have drawn everything again.
    const hit = target.isConnected ? target : under(event) ?? viewport;
    const base = { pointer: event.pointerId, sx: event.clientX, sy: event.clientY, moved: false };
    const boxNode = hit.closest<HTMLElement>("[data-entity]");
    const p = toWorld(event);
    viewport.setPointerCapture(event.pointerId);
    if (editable && !codeError && tool && boxNode) {
      const at = endAt(hit);
      if (typeof at === "string") { say(at, true); return; }
      if (!at) return;
      if (tool.from) { connect(tool.from, at, tool.kind); return; }
      tool.from = at;
      drag = { ...base, kind: "line", from: at, start: p, infer: false };
      render();
      say(`From ${at.column ? `${at.name}.${at.column}` : at.name}: now click the other end (Escape cancels).`);
      return;
    }
    if (tool && !boxNode) { arm(null); }
    if (editable && !codeError && hit.closest("[data-dot]")) {
      const at = endAt(hit);
      if (at && typeof at !== "string") { drag = { ...base, kind: "line", from: at, start: p, infer: true }; return; }
    }
    if (editable && boxNode) {
      const name = boxNode.dataset.entity!;
      const row = hit.closest<HTMLElement>("[data-row]")?.dataset.row?.split(":");
      selection = row ? { kind: "row", name, section: row[0] as Section, index: Number(row[1]) } : { kind: "entity", name };
      drag = { ...base, kind: "box", name, at: positions.get(name)!, before: snapshot() };
      render();
      return;
    }
    const edge = editable ? hit.closest("[data-relation]") : null;
    if (edge) { selection = { kind: "relation", index: Number(edge.getAttribute("data-relation")) }; render(); return; }
    drag = { ...base, kind: "pan", px: panX, py: panY };
  };
  const onPointerMove = (event: PointerEvent) => {
    if (tool?.from && !drag) { drawTemp(tool.from, toWorld(event)); return; }
    if (!drag || event.pointerId !== drag.pointer) return;
    const dx = event.clientX - drag.sx, dy = event.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (drag.kind === "pan") { panX = drag.px + dx; panY = drag.py + dy; applyView(); return; }
    if (drag.kind === "line") { drawTemp(drag.from, toWorld(event)); return; }
    const to = { x: snap(drag.at.x + dx / zoom), y: snap(drag.at.y + dy / zoom) };
    const now = positions.get(drag.name);
    if (!now || (now.x === to.x && now.y === to.y)) return;
    positions.set(drag.name, to);
    // Only this box and the lines move: no need to draw the rest again.
    const node = [...nodes.children].find(n => (n as HTMLElement).dataset.entity === (drag as { name: string }).name) as HTMLElement | undefined;
    if (node) { node.style.left = `${to.x}px`; node.style.top = `${to.y}px`; }
    drawLines();
  };
  function drawTemp(from: End, to: Point): void {
    const r = rectOf(from.name);
    if (!r) return;
    const y = from.column ? r.y + (boxes.get(from.name)!.rows.find(x => x.text === from.column)?.y ?? 0) + ROW / 2 : r.y + r.h / 2;
    const x = from.column ? (to.x < r.x + r.w / 2 ? r.x : r.x + r.w) : r.x + r.w / 2;
    temp.setAttribute("d", `M${x} ${y} L${to.x} ${to.y}`);
  }
  const onPointerUp = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const d = drag;
    drag = null;
    if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
    if (d.kind === "pan") { if (!d.moved && selection) { selection = null; render(); hint(); } return; }
    if (d.kind === "line") {
      temp.removeAttribute("d");
      if (!d.moved) return; // a click: the second click ends the relation
      const at = endAt(under(event));
      if (at && typeof at !== "string") connect(d.from, at, d.infer ? inferRef(d.from, at) : tool!.kind);
      else { tool = null; render(); if (at) say(at, true); else hint(); }
      return;
    }
    if (d.moved) {
      undoStack.push(d.before);
      redoStack.length = 0;
      lastTyped = 0;
      publish();
      renderBars();
      return;
    }
    // Drawing again replaces the clicked nodes, so double clicks are told apart here.
    const key = JSON.stringify(selection), time = event.timeStamp;
    if (lastClick.key === key && time - lastClick.time < 450) { lastClick = { key: "", time: 0 }; editSelection(); }
    else lastClick = { key, time };
  };
  const onPointerCancel = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (drag.kind === "box") positions = new Map(drag.before.positions);
    drag = null;
    tool = null;
    temp.removeAttribute("d");
    render();
  };
  function editSelection(): void {
    if (selection?.kind === "entity") startEditing({ kind: "name", name: selection.name });
    else if (selection?.kind === "row") startEditing({ kind: "row", name: selection.name, section: selection.section, index: selection.index });
  }
  // The wheel over the diagram zooms it and never scrolls the page behind it.
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const delta = Math.max(-200, Math.min(200, event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1)));
    const p = local(event);
    if (delta) zoomAt(zoom * Math.exp(-delta * 0.0015), p.x, p.y);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // Also after clicking a toolbar button, but never while typing in a field.
    if (disposed || event.defaultPrevented || event.isComposing || (event.target as Element).matches("input, textarea, select") || event.target === grip) return;
    const mod = event.metaKey || event.ctrlKey, key = event.key.toLowerCase();
    const use = (fn: () => void) => { event.preventDefault(); fn(); };
    if (!mod && (key === "+" || key === "=")) return use(() => zoomBy(1.25));
    if (!mod && key === "-") return use(() => zoomBy(1 / 1.25));
    if (!mod && key === "0") return use(() => fit());
    if (!editable) return;
    if (mod && !event.altKey && key === "z") return use(event.shiftKey ? redo : undo);
    if (mod && !event.altKey && key === "y") return use(redo);
    if (!selection) return;
    if (key === "delete" || key === "backspace") return use(deleteSelection);
    if (key === "f2") return use(editSelection);
    const step = ({ arrowleft: [-10, 0], arrowright: [10, 0], arrowup: [0, -10], arrowdown: [0, 10] } as Record<string, [number, number]>)[key];
    if (step && selection.kind === "entity") {
      const { name } = selection, p = positions.get(name)!;
      use(() => { remember(); positions.set(name, { x: p.x + step[0], y: p.y + step[1] }); publish(); render(); });
    }
  };
  let gripFrom: { pointer: number; y: number; height: number } | null = null;
  const resize = (height: number) => { body.style.height = `${Math.round(Math.min(MAX_VIEW, Math.max(MIN_VIEW, height)))}px`; };
  const onGripDown = (event: PointerEvent) => { if (event.button === 0) { gripFrom = { pointer: event.pointerId, y: event.clientY, height: body.getBoundingClientRect().height }; grip.setPointerCapture(event.pointerId); event.preventDefault(); } };
  const onGripMove = (event: PointerEvent) => { if (gripFrom?.pointer === event.pointerId) resize(gripFrom.height + event.clientY - gripFrom.y); };
  const onGripUp = (event: PointerEvent) => { if (gripFrom?.pointer === event.pointerId) gripFrom = null; };
  const onGripKey = (event: KeyboardEvent) => { if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); resize(body.getBoundingClientRect().height + (event.key === "ArrowDown" ? 40 : -40)); } };
  grip.addEventListener("pointerdown", onGripDown);
  grip.addEventListener("pointermove", onGripMove);
  grip.addEventListener("pointerup", onGripUp);
  grip.addEventListener("pointercancel", onGripUp);
  grip.addEventListener("keydown", onGripKey);
  viewport.addEventListener("pointerdown", onPointerDown);
  viewport.addEventListener("pointermove", onPointerMove);
  viewport.addEventListener("pointerup", onPointerUp);
  viewport.addEventListener("pointercancel", onPointerCancel);
  viewport.addEventListener("wheel", onWheel, { passive: false });
  root.addEventListener("keydown", onKeyDown);
  // A folded card has no size: fit once it gets one.
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { if (!fitted && viewport.clientWidth) fit(); });
  observer?.observe(viewport);

  load(options.answer);
  render();
  hint();

  return {
    root,
    state,
    setAnswer(next) {
      if (disposed || (next.source === source && JSON.stringify(next.layout) === JSON.stringify(answer().layout))) return;
      stopEditing();
      load(next);
      render();
      hint();
    },
    setEditable(next) {
      if (disposed || next === editable) return;
      if (!next) { closeEditing(); tool = null; if (drag?.kind !== "pan") drag = null; }
      editable = next;
      render();
      hint();
    },
    focus() { if (!disposed) (codeOpen && !uml && !boxes.size ? code.input : viewport).focus({ preventScroll: true }); },
    key(key) {
      if (disposed) return false;
      const active = doc.activeElement as HTMLElement | null;
      if (!active || !root.contains(active)) return false;
      if (editing && active === editing.input) { inlineKey(key === "Shift+Enter" ? "Enter" : key); return true; }
      if (active === code.input) {
        if (key === "Escape") { viewport.focus({ preventScroll: true }); return true; }
        return code.key(key);
      }
      if (props.contains(active)) {
        if (key === "Tab") {
          const all = [...props.querySelectorAll<HTMLElement>("input, select, button")];
          const index = all.indexOf(active) + 1;
          active.blur(); // saves a field, which draws the bar again
          const next = [...props.querySelectorAll<HTMLElement>("input, select, button")][index];
          (next ?? viewport).focus({ preventScroll: true });
          return true;
        }
        if (active.tagName !== "BUTTON") { active.blur(); viewport.focus({ preventScroll: true }); return true; }
      }
      if (key === "Enter" && active.tagName === "BUTTON") { active.click(); return true; }
      if (key === "Escape" && (tool || selection)) { tool = null; selection = null; temp.removeAttribute("d"); render(); hint(); viewport.focus({ preventScroll: true }); return true; }
      return false;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      editing = null;
      observer?.disconnect();
      root.remove();
    },
  };
}
