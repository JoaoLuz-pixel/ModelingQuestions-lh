/** Admit the BUILT plugin with the real host code of every LearnHarness version
 * from 0.6.0 on (release tags, the checkout's HEAD and upstream/main):
 *   npm run build && npm run test:hosts [-- ../learnharness]
 * Only reads the checkout: each version's source is extracted to a temporary
 * folder that borrows the checkout's node_modules. */
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const checkout = path.resolve(process.argv[2] ?? path.join(root, "..", "learnharness"));
const git = (...args) => spawnSync("git", ["-C", checkout, ...args], { encoding: "utf8" });
const old = tag => { const [a, b] = tag.slice(1).split(".").map(Number); return a === 0 && b < 6; };
const refs = git("tag", "--list", "v*", "--sort=v:refname").stdout.split("\n").filter(t => /^v\d+\.\d+\.\d+$/.test(t) && !old(t));
for (const ref of ["HEAD", "upstream/main"]) if (git("rev-parse", "--verify", "--quiet", ref).status === 0) refs.push(ref);
if (!refs.length) { console.error(`No LearnHarness versions found in ${checkout}.`); process.exit(1); }

const stage = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosts-"));
const loader = createRequire(import.meta.url).resolve("tsx");
const check = ref => new Promise(resolve => {
  const dir = path.join(stage, ref.replace(/\W/g, "_"));
  fs.mkdirSync(dir);
  const archive = path.join(dir, "src.tar");
  const packed = git("archive", "-o", archive, ref, "src", "scripts", "package.json", "tsconfig.json");
  const unpacked = packed.status === 0 ? spawnSync("tar", ["-xf", archive, "-C", dir], { encoding: "utf8" }) : packed;
  if (unpacked.status !== 0) { console.log(`✖ ${ref}: ${unpacked.stderr}`); resolve(1); return; }
  fs.symlinkSync(path.join(checkout, "node_modules"), path.join(dir, "node_modules"), "dir");
  const child = spawn(process.execPath, ["--import", loader, path.join(root, "tests", "host-check.mjs"), dir, path.join(root, "dist")], { cwd: dir });
  let output = "";
  child.stdout.on("data", d => { output += d; });
  child.stderr.on("data", d => { output += d; });
  child.on("close", code => { console.log(code === 0 ? `✔ ${ref} (${JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version})` : `✖ ${ref}\n${output}`); resolve(code ?? 1); });
});
try {
  // A few at a time: enough to be quick without loading the machine.
  const queue = [...refs];
  let failed = 0;
  await Promise.all(Array.from({ length: Math.min(4, os.availableParallelism()) }, async () => { for (let ref; (ref = queue.shift());) if (await check(ref)) failed++; }));
  console.log(failed ? `${failed} of ${refs.length} versions failed` : `All ${refs.length} versions admit the plugin`);
  process.exitCode = failed ? 1 : 0;
} finally { fs.rmSync(stage, { recursive: true, force: true }); }
