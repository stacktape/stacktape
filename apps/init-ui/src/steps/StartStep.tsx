import { Button } from '@stacktape/ui-react/button';
import { Fragment } from 'react';
import type { WizardState } from '../session';
import { USUAL_TIME } from '../workspace/scan-activity';
import { filenameFor } from './review-model';
import { type AnalyzerChoice, AnalyzerPicker, useAnalyzerChoice } from './start/analyzer';

type JourneyStep = { id: 'analyze' | 'review' | 'deploy' | 'live'; name: string; time: string; text: string };

/** The four steps from here to a running app, each with a rough time and what happens in it. */
const journey = (choice: AnalyzerChoice): JourneyStep[] => [
  {
    id: 'analyze',
    name: 'Analyze',
    // Without an agent the analysis reads a handful of files and is done in seconds.
    time: choice.usesAi ? USUAL_TIME : 'a few seconds',
    text: choice.usesAi
      ? `${choice.agent?.label} reads your code and works out what your app needs.`
      : 'Stacktape reads your manifests and config files to see what your app needs.'
  },
  {
    id: 'review',
    name: 'Review',
    time: 'a few minutes',
    text: 'See the architecture and estimated monthly cost. Change anything you want.'
  },
  {
    id: 'deploy',
    name: 'Deploy',
    // What is in the app is not known yet: from the shortest to the longest the Deploy step will say.
    time: '3–18 min',
    text: 'Stacktape creates the resources in your AWS account when you deploy.'
  },
  {
    id: 'live',
    name: 'Live',
    time: 'right after',
    text: 'Your app runs on AWS, with a URL for any public service.'
  }
];

/**
 * A project name with places to wrap after its separators: `acme-customer-portal` breaks after a dash, as a person
 * would hyphenate it, and the heading keeps one size for every name.
 */
const wrappableName = (name: string): string[] => name.split(/(?<=[-_./])/);

/** What the machine lacks for the last step, said here so it is not news there. Analyzing works without it. */
const awsNote = (state: WizardState): string | undefined =>
  state.awsIdentity === undefined || state.awsIdentity.available
    ? undefined
    : state.awsIdentity.reason === 'rejected'
      ? 'AWS rejected the credentials on this machine. You can fix that on the Deploy step.'
      : 'This machine has no AWS credentials yet. You can add them on the Deploy step.';

/** What the CLI reports about a run. Signed in, it belongs to the account; otherwise nothing in it names anyone. */
const usageNote = (state: WizardState): string =>
  state.stacktapeAccount === undefined
    ? 'Sends usage statistics.'
    : state.stacktapeAccount.signedIn
      ? 'Sends usage statistics and crash reports, linked to your Stacktape account.'
      : 'Sends anonymous usage statistics, never code or names.';

/**
 * The first screen: the four steps from here to a running app as a track across the page (on a phone, down it), then
 * how the project is analyzed and the button that starts it. The analyzer starts on the CLI's recommendation: the best
 * coding agent on this machine with its own model, or Stacktape without AI when there is none.
 */
export function StartStep({
  state,
  onStart,
  failure,
  isBusy,
  isLocked
}: {
  state: WizardState;
  onStart: (agentId: string, modelId: string) => void;
  /** Why the last press of the button did not start the analysis. */
  failure: string | undefined;
  isBusy: boolean;
  /** Disconnected from the CLI: the analysis cannot start until it is back. */
  isLocked: boolean;
}) {
  const choice = useAnalyzerChoice(state.agents ?? [], state.choice);
  // Opened again from a later step, to have the project analyzed another way.
  const isAgain = state.phase === 'reviewing';
  return (
    <div className="w-start w-enter">
      <div className="w-start-body">
        <h1 className="w-start-title">
          Deploy{' '}
          <span className="w-start-name">
            {wrappableName(state.projectName).map((part, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- positions in a fixed name.
              <Fragment key={index}>
                {index > 0 && <wbr />}
                {part}
              </Fragment>
            ))}
          </span>{' '}
          to your AWS account
        </h1>

        <ol aria-label="From here to a running app" className="w-start-track">
          {journey(choice).map((step, index) => (
            <li className={`w-start-step is-${step.id}${index === 0 ? ' is-next' : ''}`} key={step.id}>
              <span aria-hidden className="w-start-stop">
                {index + 1}
              </span>
              <span className="w-start-step-name">{step.name}</span>
              <span className="w-start-time w-tape">{step.time}</span>
              <p className="w-start-text">{step.text}</p>
            </li>
          ))}
        </ol>

        <div className="w-start-go">
          <div className="w-start-action">
            <AnalyzerPicker choice={choice} isDisabled={isBusy} />
            <Button
              className="w-start-button"
              disabled={isLocked}
              isLoading={isBusy}
              onClick={() => onStart(choice.agentId, choice.modelId)}
              variant="primary"
            >
              {isAgain ? 'Analyze again' : 'Analyze my project'}
            </Button>
          </div>
          <div className="w-start-notes">
            {failure === undefined ? (
              <p>
                {isAgain
                  ? 'Replaces the proposal you have now, and your changes to it.'
                  : "Doesn't change your code or create anything on AWS. No Stacktape account needed."}
              </p>
            ) : (
              <p className="is-error" role="alert">
                {failure}
              </p>
            )}
            {state.existingConfig !== undefined && (
              <p>
                Your {state.existingConfig.split(/[\\/]/).at(-1)} stays unchanged. The new one is saved as{' '}
                {filenameFor('yaml', true)}.
              </p>
            )}
            <p>{awsNote(state)}</p>
          </div>
        </div>
      </div>

      <p className="w-start-foot">
        {usageNote(state)} <span className="w-mono-inline">STP_DISABLE_TELEMETRY=1</span> turns this off.
      </p>
    </div>
  );
}
