/**
 * Scoring what the pipeline produces, per stage rather than only end to end.
 *
 * A three-stage pipeline you can only score end to end is a three-stage pipeline you cannot debug:
 * "the config was wrong" does not say whether a probe missed something, the agent misread it, or the
 * composer mapped it badly. So each case reports where it lost points.
 *
 * Two metrics matter more than they look, and neither is a pass/fail:
 *
 * - **Things assumed.** Nothing is asked any more, but every assumption is still a detector we did
 *   not write. The count is the honest measure of how good the deterministic half is, and it should
 *   fall over time.
 * - **Claims dropped for bad citations.** How much the model is making up. It should be near zero on
 *   a healthy provider, and a jump is the first sign that a vendor changed something under us.
 *
 * Running with no agent is the baseline every provider is measured against. If a provider does not
 * beat the probes, it is not earning the user's tokens.
 */

import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runGreenfieldMission, type AgentRunner, type GreenfieldResult } from '../missions/greenfield';

type EvalExpectation = {
  /** Resource names and their Stacktape type, as the composer should emit them. */
  resources?: Record<string, string>;
  /** `resources` lists every resource: anything else composed is a failure. */
  onlyResources?: boolean;
  /** Top-level configuration keys that must not be emitted (`cloudformationResources`). */
  configAbsent?: readonly string[];
  /** Dependency kinds the analysis must find, in any order. */
  dependencyKinds?: readonly string[];
  /** Dependency kinds it must NOT invent. */
  absentDependencyKinds?: readonly string[];
  /** Whether the result should be ready to deploy without further answers. */
  deployable?: boolean;
  /** Decisions the run must have taken on the user's behalf rather than asked about. */
  assumesKinds?: string[];
  /** Ceiling on questions asked. Exceeding it is a regression in the deterministic half. */
  maxQuestions?: number;
  /**
   * Claims the sensors must CATCH, named by the uncertainty kind they should raise.
   *
   * Every other expectation here asserts that good input passes. Without this one the corpus can
   * only tell us the pipeline is permissive, never that it is discriminating — and a suite reporting
   * "0 claims dropped" would look identical whether the verifier is working or switched off. Asking
   * "if a sensor never fires, is that quality or blindness?" is only answerable if some cases
   * require it to fire.
   */
  raisesQuestionKinds?: readonly string[];
  /** Deploy-time scripts the composition must emit, by name — the migration hook above all. */
  scriptNames?: readonly string[];
  /**
   * Environment entries a composed resource must carry, value included.
   *
   * The wiring is the part a deploy cannot check — infrastructure that exists next to an app that
   * cannot reach it deploys green — so the corpus has to assert the emitted values directly.
   */
  serviceEnvironment?: ReadonlyArray<{ resource: string; name: string; value: string }>;
  /** The port the saved service must route traffic to, independently of agent prose. */
  servicePorts?: ReadonlyArray<{ resource: string; port: number }>;
  /**
   * Values at dotted paths inside a composed resource's properties (`events.0.properties.authorizer`). `undefined`
   * asserts that nothing is there, which is how a dropped unsafe setting is checked.
   */
  resourceProperties?: ReadonlyArray<{ resource: string; path: string; value: unknown }>;
  /** Text each of which some "Before you deploy" gap must contain. */
  gapsInclude?: readonly string[];
  /** Text no gap may contain. */
  gapsExclude?: readonly string[];
};

const valueAt = (value: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (current, key) =>
        typeof current === 'object' && current !== null ? (current as Record<string, unknown>)[key] : undefined,
      value
    );

export type EvalCase = {
  name: string;
  /** A fixture repository, written to a temporary directory for the run. */
  files: Record<string, string>;
  expect: EvalExpectation;
};

type EvalFailure = {
  /** Which stage lost the point, so a failure names its own cause. */
  stage: 'facts' | 'verification' | 'composition';
  detail: string;
};

export type EvalScore = {
  name: string;
  passed: boolean;
  failures: EvalFailure[];
  /** Every question is a detector we did not write. */
  questionsAsked: number;
  /** How much the model made up. Should be near zero. */
  claimsDropped: number;
  servicesFound: number;
  dependenciesFound: number;
};

const writeFixture = async (files: Record<string, string>): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'stacktape-eval-'));
  for (const [path, contents] of Object.entries(files)) {
    const absolute = join(root, path);
    await mkdir(join(absolute, '..'), { recursive: true });
    await writeFile(absolute, contents, 'utf8');
  }
  return root;
};

/** Run `use` against a fixture repository written to a temporary directory, then remove it. */
export const withFixture = async <Result>(
  files: Record<string, string>,
  use: (root: string) => Promise<Result>
): Promise<Result> => {
  const root = await writeFixture(files);
  try {
    return await use(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const scoreResult = (evalCase: EvalCase, result: GreenfieldResult): EvalScore => {
  const failures: EvalFailure[] = [];
  const { expect: expected } = evalCase;

  const foundKinds = new Set(result.facts.dependencies.map((dependency) => dependency.kind));
  for (const kind of expected.dependencyKinds ?? []) {
    if (!foundKinds.has(kind as never)) {
      failures.push({ stage: 'facts', detail: `Expected a ${kind} dependency; none was found.` });
    }
  }
  for (const kind of expected.absentDependencyKinds ?? []) {
    if (foundKinds.has(kind as never)) {
      failures.push({ stage: 'facts', detail: `Invented a ${kind} dependency that the repository does not use.` });
    }
  }

  if (expected.resources !== undefined) {
    const composed = result.composition.config.resources;
    for (const [name, type] of Object.entries(expected.resources)) {
      const actual = composed[name];
      if (actual === undefined) {
        failures.push({ stage: 'composition', detail: `Expected a resource named "${name}".` });
      } else if (actual.type !== type) {
        failures.push({ stage: 'composition', detail: `"${name}" is a ${actual.type}; expected a ${type}.` });
      }
    }
  }

  if (expected.onlyResources === true && expected.resources !== undefined) {
    for (const name of Object.keys(result.composition.config.resources)) {
      if (!(name in expected.resources)) {
        failures.push({ stage: 'composition', detail: `Composed an unexpected resource "${name}".` });
      }
    }
  }
  for (const key of expected.configAbsent ?? []) {
    if (key in result.composition.config) {
      failures.push({ stage: 'composition', detail: `Emitted a top-level "${key}" section.` });
    }
  }

  for (const scriptName of expected.scriptNames ?? []) {
    if (result.composition.config.scripts?.[scriptName] === undefined) {
      failures.push({ stage: 'composition', detail: `Expected a script named "${scriptName}"; none was emitted.` });
    }
  }

  for (const wiring of expected.serviceEnvironment ?? []) {
    const resource = result.composition.config.resources[wiring.resource];
    const environment = (resource?.properties.environment ?? []) as Array<{ name: string; value: unknown }>;
    const entry = environment.find((variable) => variable.name === wiring.name);
    if (entry === undefined) {
      failures.push({
        stage: 'composition',
        detail: `Expected "${wiring.resource}" to carry the ${wiring.name} variable; it does not.`
      });
    } else if (entry.value !== wiring.value) {
      failures.push({
        stage: 'composition',
        detail: `${wiring.name} on "${wiring.resource}" is ${String(entry.value)}; expected ${wiring.value}.`
      });
    }
  }

  for (const { resource, port } of expected.servicePorts ?? []) {
    if (result.composition.config.resources[resource]?.properties.port !== port) {
      failures.push({ stage: 'composition', detail: `Expected "${resource}" to route to port ${port}.` });
    }
  }

  for (const { resource, path, value } of expected.resourceProperties ?? []) {
    const actual = valueAt(result.composition.config.resources[resource]?.properties, path);
    if (!isDeepStrictEqual(actual, value)) {
      failures.push({
        stage: 'composition',
        detail: `"${resource}" has ${JSON.stringify(actual)} at ${path}; expected ${JSON.stringify(value)}.`
      });
    }
  }

  for (const text of expected.gapsInclude ?? []) {
    if (!result.composition.gaps.some((gap) => gap.message.includes(text))) {
      failures.push({
        stage: 'composition',
        detail: `Expected a gap mentioning "${text}". Gaps: ${result.composition.gaps.map((gap) => gap.message).join(' | ') || 'none'}`
      });
    }
  }

  for (const text of expected.gapsExclude ?? []) {
    const gap = result.composition.gaps.find((candidate) => candidate.message.includes(text));
    if (gap !== undefined) {
      failures.push({ stage: 'composition', detail: `Expected no gap mentioning "${text}". Found: ${gap.message}` });
    }
  }

  if (expected.deployable !== undefined && result.composition.deployable !== expected.deployable) {
    failures.push({
      stage: 'composition',
      detail: `deployable was ${result.composition.deployable}; expected ${expected.deployable}. Assumed: ${result.composition.assumptions.map((entry) => entry.kind).join(', ') || 'none'}`
    });
  }

  // `composition.assumptions`, not `facts.uncertainties`. Composition decides some things itself —
  // keeping a live database rather than replacing it is one — and only the composition holds both.
  // This has now caught the same team out twice: the wizard silently ignored answers to exactly
  // those questions, and this scorer reported a sensor as blind when it had fired correctly.
  const assumptions = result.composition.assumptions;
  const raisedKinds = new Set(assumptions.map((entry) => entry.kind));
  for (const kind of [...(expected.raisesQuestionKinds ?? []), ...(expected.assumesKinds ?? [])]) {
    if (!raisedKinds.has(kind as never)) {
      failures.push({
        stage: 'verification',
        detail: `Expected a "${kind}" question to be raised; the sensors let this through. Raised: ${[...raisedKinds].join(', ') || 'nothing'}.`
      });
    }
  }

  // Assumptions are not free even though they never interrupt: each one is something the pipeline
  // could not work out, and a run that assumes ten things is a run that read the project badly.
  const questionsAsked = assumptions.length;
  if (expected.maxQuestions !== undefined && questionsAsked > expected.maxQuestions) {
    failures.push({
      stage: 'facts',
      detail: `Assumed ${questionsAsked} things; at most ${expected.maxQuestions} expected. Each one is a detector we did not write.`
    });
  }

  return {
    name: evalCase.name,
    passed: failures.length === 0,
    failures,
    questionsAsked,
    claimsDropped: assumptions.filter((entry) => entry.kind === 'unconfirmed-claim').length,
    servicesFound: result.facts.services.length,
    dependenciesFound: result.facts.dependencies.length
  };
};

/**
 * Run one case.
 *
 * `runAgent` is omitted for the baseline and supplied as a replay runner for a recorded provider, so
 * the same harness scores both without a second code path.
 */
export const runEvalCase = async (evalCase: EvalCase, runAgent?: AgentRunner): Promise<EvalScore> =>
  withFixture(evalCase.files, async (root) => {
    const result = await runGreenfieldMission({
      repositoryRoot: root,
      projectName: 'eval',
      ...(runAgent === undefined ? {} : { runAgent })
    });
    return scoreResult(evalCase, result);
  });
