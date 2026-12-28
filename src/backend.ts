import type { PluginBackendContext } from "learnharness-plugin-api";
import { definition, instructions, practiceInstructions, probeInstructions, problemDefinition, readPayload } from "./contract.ts";
import { gradeModel } from "./grader.ts";
import { OP_INSTALL, OP_RELEASES } from "./update/shared.ts";
import { createUpdater, DEFAULT_REPOSITORY, githubRepository, readAppVersion } from "./update/updater.ts";

/**
 * Uses only API present since LearnHarness 0.6.0: question and problem types,
 * their grading/processing hooks, additive agent instructions and the frontend
 * call bridge. The check is a pure in-process comparison: no files, processes or
 * network. The only network and file access is the version switcher in the
 * plugin's settings, and only when the learner asks for it there.
 */
export function activate(ctx: PluginBackendContext): () => void {
  const unregisterQuestion = ctx.registerQuestionType({
    ...definition,
    gradeAnswer(context) { return gradeModel(readPayload(context.input.payload), context.answer); },
  });
  const unregisterProblem = ctx.registerProblemType({
    ...problemDefinition,
    processSubmission(context) { return gradeModel(readPayload(context.input.payload), context.submission); },
  });
  const unregisterPracticeInstructions = ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions });
  const unregisterProbeInstructions = ctx.registerInstructions({ agents: ["prober"], text: probeInstructions });
  const unregisterInstructions = ctx.registerInstructions({ agents: ["teacher"], text: instructions });
  const updater = createUpdater({
    directory: ctx.directory,
    currentVersion: ctx.manifest.version,
    repository: githubRepository((ctx.manifest as { repository?: unknown }).repository) ?? DEFAULT_REPOSITORY,
    appVersion: readAppVersion(),
  });
  const unregisterReleases = ctx.handle(OP_RELEASES, input => updater.list((input as { force?: unknown } | null)?.force === true));
  const unregisterInstall = ctx.handle(OP_INSTALL, input => updater.install(input));
  return () => {
    unregisterInstall();
    unregisterReleases();
    unregisterInstructions();
    unregisterProbeInstructions();
    unregisterPracticeInstructions();
    unregisterProblem();
    unregisterQuestion();
  };
}
