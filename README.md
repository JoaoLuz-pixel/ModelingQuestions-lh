<p align="center">
  <a href="#editor">Editor</a> ·
  <a href="#how-answers-are-checked">Checking</a> ·
  <a href="#question-contract-version-1">Question contract</a> ·
  <a href="#compatibility">Compatibility</a> ·
  <a href="#install">Install</a> ·
  <a href="#development">Development</a> ·
  <a href="#license">License</a>
</p>

# Modeling questions

A LearnHarness plugin for **teaching questions and practice problems about modeling**. It is not tied to
any course: the teacher is told to pick the notation from what *you* are studying, and to take the
domain and vocabulary from your material.

| Notation | When | Written in |
| --- | --- | --- |
| `database` | You are learning to design or build databases: tables, keys and relations, in [dbdiagram](https://dbdiagram.io)'s style | [DBML](https://dbml.dbdiagram.io) |
| `uml` | Any other modeling, in any subject: UML class diagrams | [PlantUML](https://plantuml.com/class-diagram) class syntax |

**If modeling is not part of what you study, the teacher is told never to use these questions.** That means
your goal, plan, material or messages have to be about modeling or designing a structure. Other UML
diagrams (sequence, state, activity, use case) are not supported.

You draw on a canvas or type the code, and each one follows the other.

![The UML editor: an abstract class Shape with its subclass, the interface it implements and a composition](docs/uml.png)

![The database editor: DBML on the left and two related tables on the right](docs/database.png)

- **Probing:** while the app finds out what you already know, it gets a `modeling_probe` tool for one small
  diagram. It only measures, so you see how much matches but not the solution.
- **Teaching:** once there is a plan, the teacher gets a `modeling_question` tool (label *Modeling question*).
- **Practice:** practice agents get a `modeling_problem` tool (label *Modeling problem*). It allows
  repeated submissions, and only the native `conclude` tool closes the problem.
- **Checking happens in the app's process**: nothing is executed, and no file or network is used.
  The only network and file access is the *Version* settings page, when you open it.

## Editor

- **Adding:** `+ Class`, `+ Interface`, `+ Table`… opens the name for typing. **Tab** goes on to the
  attributes and then the methods (or the columns). **Enter** saves a row and opens the next one,
  and **Escape** ends.
- **Rows are typed as text:** `- name: String`, `+ total(vat: double): double` (Java order such as
  `private String name` works too), or `customer_id integer [not null]`.
- **Changing:** double-click a name or a row, or select it and press F2. The bar at the bottom has the
  rest: visibility, static, abstract, PK, not null, unique, order, header colour, multiplicities.
- **Relations in UML:** pick the kind, then click one class and the other, or drag between them. The
  line under the diagram says which end goes first.
- **Relations in databases:** drag from the dot beside a column to another column. The key becomes
  the "one" side. Or pick *Many to one*, *One to one* or *Many to many* and click both columns.
- **Code:** the **Code** button shows the panel. It starts open for databases. A mistake is marked on
  its line and the last correct diagram stays on screen until you fix it. An answer with a mistake
  can't be submitted.
- **View:** the wheel zooms, dragging the background pans, **Fit** shows everything, **Arrange**
  places every box automatically, and the grip under the diagram changes its height.
- **Keys:** Delete, Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, arrows to move a box, `+` `−` `0` to zoom. Enter on the
  canvas submits through the app.

Drawing on the canvas writes the code again in a standard layout, so **comments in the code are lost**
when you then edit on the canvas. Typing in the code panel keeps them.

### What is understood

- **PlantUML:** `class` (with generics), `abstract class`, `interface`, `enum`, `extends`, `implements`,
  members with `+ - # ~`, `{static}` and `{abstract}`, all six relations in both directions with
  multiplicities and labels. Notes, `skinparam`, `hide` and comments are ignored. Packages are not supported.
- **DBML:** `Table` (alias, header colour, note), columns with `pk`, `not null`, `unique`, `increment`,
  `default`, `note` and inline `ref`, `indexes` with composite keys, `Enum`, and `Ref` in its short and long
  forms, composite ones and schemas included. `Project`, `TableGroup` and checks are ignored.

## How answers are checked

The teacher writes a **reference** diagram and the plugin compares yours with it **only on what the
reference states**. If the reference gives an attribute no type, no type is expected.

- **Names** match whatever the case, accents, plural, underscores or word order: `customer_id` =
  `idCustomer`, `Order` = `orders`. The teacher can list synonyms.
- **Types** match by meaning: `int` = `INTEGER`, `varchar(80)` = `text`, `List<Order>` = `Order[]`.
- **Relations** match in either direction when that means the same: `a.id < b.a_id` =
  `b.a_id > a.id`. A foreign key that is unique counts as one-to-one. A foreign key may have its own name.
- **Extra elements** are listed but never counted as wrong.

The result is an observation for the teacher, **not a grade**: another design can be just as good. The
badge says *Matches the reference* or *Differs from the reference*.

After a teaching question you can open *Check details*, the *Reference diagram* and the *Model solution*.
While a practice problem is open you only see how much matches per aspect, and warnings about your own
diagram, so nothing gives the solution away before `conclude`.

## Question contract (version 1)

Teacher (`modeling_question`) payload; the host adds `question`, `type` and `nodeId`:

```jsonc
{
  "notation": "database",              // or "uml"
  "reference": "Table orders { … }",   // DBML or PlantUML
  "starter": "Table orders { … }",     // optional: a diagram to complete or correct
  "aliases": [{ "name": "orders.total", "accept": ["amount"] }],   // optional synonyms
  "modelSolution": "Markdown, shown only after submission"
}
```

Probing (`modeling_probe`) takes the same payload without `modelSolution`. Practice (`modeling_problem`) takes the same payload without `modelSolution`, which is the host's
common field there.

**The answer** is `{ "source": "…", "layout": [{ "name", "x", "y" }] }`: the diagram as text, which the
teacher reads directly, and where each box was placed.

**The check result** is saved with the answer and given to the model:

```ts
{
  status: "matches" | "differs" | "error";
  passed: number; total: number;
  aspects: Record<string, [passed: number, total: number]>;
  differences: string[];   // "Missing relation: Circle extends Shape."
  extra: string[];         // in the answer, not in the reference
  warnings: string[];      // no primary key, inheritance cycles, mismatched key types…
  message?: string;
}
```

## Compatibility

| LearnHarness | Status |
| --- | --- |
| 0.6.0 and newer (original project and the JoaoLuz-pixel fork) | Supported |
| older than 0.6.0 | Not possible: these apps have no question/problem plugin API |

The plugin uses only API that shipped in **0.6.0**. The type-only SDK in [`.sdk/`](.sdk/) comes from that
version, so newer API fails `npm run typecheck`. `npm run test:hosts` also runs the built plugin through the
real admission and validation code of every version from 0.6.0 on.

## Install

The plugin ID is **`modeling-questions`**, and the folder name must match it.

**From a release zip** (apps with *Install plugin from file…*, such as the fork ≥ 0.7.1):
Settings → Community plugins → *Install plugin from file…* → `modeling-questions-<version>.zip`, then enable it.

**Any version ≥ 0.6.0:** extract the zip so that `<plugins-directory>/modeling-questions/dist/manifest.json`
exists. Find the plugins directory in Settings → Community plugins. Then click Refresh and enable the plugin.

Settings → Community plugins → **Modeling questions** shows the *Version* page, which updates to a newer
release or goes back to an older one. Restart LearnHarness afterwards.

## License

AGPL-3.0-only, like LearnHarness. `scripts/install-local.mjs` and the disclosure, saved-question and
model-solution views are adapted from LearnHarness by Amos Blomqvist. Not affiliated with dbdiagram or PlantUML.
