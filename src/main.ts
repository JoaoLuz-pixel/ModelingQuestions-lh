import type { PluginFrontendContext, PluginProblemRenderer, PluginQuestionRenderer } from "learnharness-plugin-api";
import { PROBLEM_TYPE_ID, QUESTION_TYPE_ID, readPayload, SUPPORTED_RENDER_VERSIONS } from "./contract.ts";
import { mountDisclosure } from "./disclosure.ts";
import { mountAnswerEditor, mountDiagramView, mountSubmissionEditor } from "./editor.ts";
import { readCheckResult, type CheckResult } from "./grader.ts";
import { readAnswerValue } from "./model/diagram.ts";
import { mountSavedQuestion } from "./question-view.ts";
import { mountCheckResult, type Detail } from "./result-view.ts";
import { mountModelSolution } from "./solution-view.ts";
import { mountReleaseSettings } from "./ui/settings.ts";

type Slots = { readonly signal: AbortSignal; readonly headerContainer?: HTMLElement; readonly footerContainer?: HTMLElement };

function mountRecordedCheck(container: HTMLElement, ctx: PluginFrontendContext, outcome: { result: unknown } | { error: string }, detail: Detail, props: Slots): () => void {
  const failure: CheckResult = {
    status: "error", passed: 0, total: 0, aspects: {}, differences: [], extra: [], warnings: [],
    message: "error" in outcome ? outcome.error : "The saved check result is unavailable.",
  };
  const result = "result" in outcome ? readCheckResult(outcome.result) : null;
  return mountCheckResult(props.footerContainer ?? container, ctx.ui, result ?? failure, detail, props.signal, props.headerContainer);
}

/** Mount several parts as one; if any fails, the earlier ones are released. */
function mountAll(signal: AbortSignal, mounts: (() => () => void)[]): (() => void) | undefined {
  const cleanups: (() => void)[] = [];
  const dispose = () => { for (const cleanup of cleanups.splice(0).reverse()) { try { cleanup(); } catch { /* keep releasing */ } } };
  try {
    for (const mount of mounts) { if (signal.aborted) return dispose; cleanups.push(mount()); }
    return dispose;
  } catch (error) { dispose(); throw error; }
}

/** Every slot used here exists since LearnHarness 0.6.0; header/footer slots are optional there too. */
export function activate(ctx: PluginFrontendContext): () => void {
  const unregisterQuestion = ctx.registerQuestionRenderer({
    id: QUESTION_TYPE_ID,
    supportedContractVersions: SUPPORTED_RENDER_VERSIONS,
    mountAnswerEditor,
    mountAnswered(container, props) {
      const payload = readPayload(props.input.payload), { notation, reference } = payload, { signal, grading } = props;
      const footer = props.footerContainer ?? container;
      const probing = props.variant === "probe";
      return mountAll(signal, [
        () => mountSavedQuestion(container, ctx.ui, props.input.question, signal),
        () => mountDiagramView(container, { notation, answer: readAnswerValue(props.answer), label: "Submitted diagram", signal }),
        ...(grading !== undefined ? [() => mountRecordedCheck(container, ctx, grading, probing ? "probe" : "reveal", props)] : []),
        // Later probes and the lesson itself may build on the same model.
        ...(probing ? [] : [
        () => mountDisclosure(footer, "reference", "Reference diagram", signal, body => mountDiagramView(body, { notation, answer: { source: reference, layout: [] }, label: "Reference diagram", signal })),
        () => mountModelSolution(footer, ctx.ui, (props.input.payload as { modelSolution?: unknown }).modelSolution, signal),
        ]),
      ]);
    },
  } satisfies PluginQuestionRenderer);
  const unregisterProblem = ctx.registerProblemRenderer({
    id: PROBLEM_TYPE_ID,
    supportedContractVersions: SUPPORTED_RENDER_VERSIONS,
    mountSubmissionEditor,
    // The problem may still be open: never show the reference or what differs from it.
    mountSubmitted(container, props) {
      const { notation } = readPayload(props.input.payload), { signal, processing } = props;
      return mountAll(signal, [
        () => mountDiagramView(container, { notation, answer: readAnswerValue(props.submission), label: "Submitted diagram", signal }),
        ...(processing !== undefined ? [() => mountRecordedCheck(container, ctx, processing, "practice", props)] : []),
      ]);
    },
  } satisfies PluginProblemRenderer);
  // Settings → this plugin: check for, update to, or go back to a release.
  const unregisterSettings = typeof ctx.registerSettings === "function"
    ? ctx.registerSettings((container: HTMLElement, signal: AbortSignal) => mountReleaseSettings(container, signal, (op, input) => ctx.call(op, input), ctx.manifest.version, ctx.ui))
    : () => {};
  return () => { try { unregisterSettings(); unregisterProblem(); } finally { unregisterQuestion(); } };
}
