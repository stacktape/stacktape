import { Button } from '@stacktape/ui-react/button';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { Spinner } from '@stacktape/ui-react/spinner';
import { Fragment, type ReactNode } from 'react';
import { BiLinkExternal } from 'react-icons/bi';
import { stackCommand } from '../../deploy-commands';
import type { WizardState } from '../../session';
import { blockedTargetCopy } from '../../target-copy';
import { stackConsoleUrl } from './aws-login';
import type { LastCheck } from './AwsConnect';
import { FIELD, stackProblemOf } from './deploy-readiness';

/** A sentence with the stack's name in it, set so that the name does not break at its dashes. */
export const withStackName = (text: string, stackName: string): ReactNode =>
  text.split(stackName).map((part, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- positions in a fixed string.
    <Fragment key={index}>
      {index > 0 && <span className="w-nobreak">{stackName}</span>}
      {part}
    </Fragment>
  ));

/**
 * The stack the deploy would go to, only when it stops the deploy: AWS is still working on it (the page waits and
 * looks again by itself), it is broken (how to clear it), or it could not be checked. A name another stack has is said
 * under the stage field instead. A new stack, and one that gets updated, say nothing here.
 */
export function StackStatus({
  target,
  commandTarget,
  isChecking,
  lastCheck,
  onCheck
}: {
  target: WizardState['deployTarget'];
  commandTarget: Parameters<typeof stackCommand>[1];
  isChecking: boolean;
  lastCheck: LastCheck | undefined;
  onCheck: () => void;
}) {
  const problem = stackProblemOf(target);
  if (target === undefined || problem === undefined || problem === 'name-taken') return null;
  const copy =
    target.status === 'blocked'
      ? blockedTargetCopy(target)
      : {
          title: 'The stack could not be checked',
          body: target.status === 'unverified' ? target.detail : ''
        };
  if (problem === 'busy') {
    return (
      <p aria-live="polite" className="w-stack-busy">
        <Spinner />
        <span>
          {copy.title}. {copy.body}
        </span>
      </p>
    );
  }
  const link =
    target.status === 'blocked' ? stackConsoleUrl(target.region, target.stackName, target.stackId) : undefined;
  return (
    <div className="w-stack-problem" id={FIELD.stack} role="alert">
      <p className="w-stack-title">{copy.title}</p>
      <p className="w-check-meta">{withStackName(copy.body, target.stackName)}</p>
      {'fix' in copy && copy.fix !== undefined && (
        <CommandLine
          command={stackCommand(copy.fix === 'delete' ? 'delete' : 'stack recover', commandTarget)}
          fill
          label="Copy the command"
        />
      )}
      <div className="w-check-again">
        <Button isLoading={isChecking} onClick={onCheck} variant="secondary">
          Check again
        </Button>
        {link !== undefined && (
          <a className="w-link inline-flex items-center gap-1" href={link} rel="noreferrer" target="_blank">
            Open the stack in AWS <BiLinkExternal aria-hidden size={12} />
          </a>
        )}
        <span aria-live="polite" className="w-quiet">
          {lastCheck === undefined || isChecking
            ? ''
            : `Checked ${lastCheck.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}: no change.`}
        </span>
      </div>
    </div>
  );
}
