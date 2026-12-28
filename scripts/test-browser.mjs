/** Run tests/browser/run.cjs in Electron against the built dist/, its scenarios at the same time.
 *   npm run build && npm run test:browser [-- screenshot-dir]
 * Electron comes from $ELECTRON, or from a sibling LearnHarness checkout
 * (../learnharness/node_modules/electron); this project does not install it. */
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
let electron = process.env.ELECTRON;
if (!electron) { try { electron = createRequire(path.join(root, "..", "learnharness", "package.json"))("electron"); } catch { /* reported below */ } }
if (!electron || !fs.existsSync(electron)) {
  console.error("Electron not found. Set ELECTRON=/path/to/electron or keep a LearnHarness checkout with node_modules next to this project.");
  process.exit(1);
}
if (!fs.existsSync(path.join(root, "dist", "main.js"))) { console.error("Run npm run build first."); process.exit(1); }
// Chromium prints GPU/dbus noise on some Linux setups; show only the harness's own lines.
const noise = /^\[\d+:\d+\/|dbus|Fontconfig|libva|GPU|viz_main/;
const run = scenario => new Promise(resolve => {
  const child = spawn(electron, [path.join(root, "tests", "browser", "run.cjs"), scenario, ...process.argv.slice(2)], { cwd: root });
  let output = "";
  child.stdout.on("data", d => { output += d; });
  child.stderr.on("data", d => { output += d; });
  const timer = setTimeout(() => { output += `\n${scenario}: timed out`; child.kill(); }, 60_000);
  child.on("close", code => { clearTimeout(timer); console.log(output.split("\n").filter(line => line.trim() && !noise.test(line)).join("\n")); resolve(code ?? 1); });
});
const codes = await Promise.all(["uml", "database", "views"].map(run));
process.exit(codes.some(Boolean) ? 1 : 0);
