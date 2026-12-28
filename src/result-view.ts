import type { PluginFrontendContext } from "learnharness-plugin-api";
import { mountDisclosure } from "./disclosure.ts";
import type { CheckResult } from "./grader.ts";

/** "reveal" lists the differences; the others keep the reference secret: practice while its problem is open, probing because it only measures. */
export type Detail = "reveal" | "practice" | "probe";

export function badgeText(result: CheckResult): string {
  if (result.status === "error") return "Could not check diagram";
  return `${result.status === "matches" ? "Matches the reference" : "Differs from the reference"} · ${result.passed}/${result.total}`;
}

/** The badge goes in the host heading slot when offered; details stay in the footer/body. */
export function mountCheckResult(container: HTMLElement, ui: Pick<PluginFrontendContext["ui"], "mountBadge">, result: CheckResult, detail: Detail, signal: AbortSignal, headerContainer?: HTMLElement): () => void {
  if (signal.aborted) return () => {};
  const doc = container.ownerDocument;
  const root = doc.createElement("div");
  root.className = "lh-model-result";
  root.dataset.checkStatus = result.status;
  const badgeRoot = doc.createElement("span");
  badgeRoot.className = "lh-model-result__badge";
  (headerContainer ?? root).append(badgeRoot);
  container.append(root);
  let badge: ReturnType<PluginFrontendContext["ui"]["mountBadge"]> | undefined;
  let detailsCleanup: (() => void) | undefined;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    try { detailsCleanup?.(); }
    finally { try { badge?.dispose(); } finally { badgeRoot.remove(); root.remove(); } }
  };
  signal.addEventListener("abort", dispose, { once: true });
  try {
    // Amber, not red: another design than the reference is not necessarily wrong.
    const color = { matches: "var(--color-green-500, #22c55e)", differs: "var(--color-amber-500, #f59e0b)", error: undefined }[result.status];
    badge = ui.mountBadge(badgeRoot, { text: badgeText(result), ...(color ? { color } : {}) }, { signal });
    if (disposed) { badge.dispose(); return dispose; }
    detailsCleanup = mountDisclosure(root, "check-details", "Check details", signal, body => renderDetails(body, result, detail));
    if (disposed) detailsCleanup();
  } catch (error) { dispose(); throw error; }
  return dispose;
}

function renderDetails(body: HTMLElement, result: CheckResult, detail: Detail) {
  const doc = body.ownerDocument;
  const p = (text: string) => { const node = doc.createElement("p"); node.textContent = text; body.append(node); };
  const list = (title: string, items: string[]) => {
    if (!items.length) return;
    p(title);
    const ul = doc.createElement("ul");
    for (const text of items) { const li = doc.createElement("li"); li.textContent = text; ul.append(li); }
    body.append(ul);
  };
  if (result.message) p(result.message);
  const aspects = Object.entries(result.aspects);
  if (aspects.length) {
    const row = doc.createElement("div");
    row.className = "lh-model-result__aspects";
    for (const [name, [passed, total]] of aspects) {
      const chip = doc.createElement("span");
      chip.className = passed === total ? "is-full" : "";
      chip.textContent = `${name} ${passed}/${total}`;
      row.append(chip);
    }
    body.append(row);
  }
  if (detail === "reveal") {
    list("Different from the reference:", result.differences);
    list("Not in the reference (not counted as wrong):", result.extra);
  } else if (result.status === "differs") p(detail === "practice"
    ? "The differences are discussed with you, not listed here, so the solution stays hidden while the problem is open."
    : "This question only finds out where to start, so the solution is not shown.");
  list("Worth checking in the diagram:", result.warnings);
  if (result.status === "differs") p("The reference is one good design; a different one can also be right.");
}
