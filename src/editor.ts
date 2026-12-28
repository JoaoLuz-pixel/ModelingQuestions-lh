import type { PluginProblemEditorHandle, PluginProblemEditorProps, PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginQuestionEditorProps } from "learnharness-plugin-api";
import { readPayload, type Payload } from "./contract.ts";
import { readAnswerValue, type Answer } from "./model/diagram.ts";
import { createModelCanvas } from "./ui/canvas.ts";

/** A draft the host hands back may come from an older build; never trust its shape. */
function fromState(state: PluginQuestionAnswerState, payload: Payload): Answer {
  if (state.status !== "empty") try { return readAnswerValue(state.value); } catch { /* start again */ }
  return { source: payload.starter ?? "", layout: [] };
}

type EditorProps = Pick<PluginQuestionEditorProps, "answer" | "active" | "signal" | "onChange"> & { readonly input: { payload: unknown } };

function mountEditor(container: HTMLElement, props: EditorProps): PluginQuestionEditorHandle {
  const payload = readPayload(props.input.payload);
  let disposed = false;
  let active = props.active;
  const publish = (state: { answer: Answer; ready: boolean }) => {
    if (!disposed && !props.signal.aborted) props.onChange({ status: state.ready ? "ready" : "unready", value: state.answer });
  };
  const canvas = createModelCanvas(container, {
    notation: payload.notation, answer: fromState(props.answer, payload), editable: active,
    label: "Diagram answer", codeOpen: payload.notation === "database",
    onChange: publish,
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    canvas.dispose();
  };
  if (props.signal.aborted) dispose();
  else {
    props.signal.addEventListener("abort", dispose, { once: true });
    publish(canvas.state());
  }
  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      canvas.setEditable(active);
      if (next.answer.status !== "empty") canvas.setAnswer(fromState(next.answer, payload));
    },
    focus() { if (!disposed && active) canvas.focus(); },
    handleKeyDown(key) {
      if (disposed || !active || props.signal.aborted) return "pass";
      return canvas.key(key) ? "handled" : "pass";
    },
    dispose,
  };
}

export function mountAnswerEditor(container: HTMLElement, props: PluginQuestionEditorProps): PluginQuestionEditorHandle {
  return mountEditor(container, props);
}

export function mountSubmissionEditor(container: HTMLElement, props: PluginProblemEditorProps): PluginProblemEditorHandle {
  const handle = mountEditor(container, {
    input: props.input, signal: props.signal, active: props.active,
    answer: props.submission, onChange: props.onChange,
  });
  return { ...handle, update(next) { handle.update({ answer: next.submission, active: next.active }); } };
}

/** A read-only diagram: a saved answer, or the reference. */
export function mountDiagramView(container: HTMLElement, options: { notation: Payload["notation"]; answer: Answer; label: string; signal: AbortSignal }): () => void {
  const canvas = createModelCanvas(container, { notation: options.notation, answer: options.answer, editable: false, label: options.label });
  canvas.root.classList.add("is-view");
  const dispose = () => { options.signal.removeEventListener("abort", dispose); canvas.dispose(); };
  if (options.signal.aborted) dispose();
  else options.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
