import { Fragment } from 'react';
import type { FailureExplanation as Explanation } from '@stacktape/console-api/failure-explanations';

/** Text with its backticked names set as code. */
export function WithCode({ text }: { text: string }) {
  return text.split(/`([^`]+)`/).map((part, index) =>
    index % 2 ? (
      // oxlint-disable-next-line react/no-array-index-key -- positions in a fixed string.
      <code className="wizard-code" key={index}>
        {part}
      </code>
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- positions in a fixed string.
      <Fragment key={index}>{part}</Fragment>
    )
  );
}

/** What went wrong and what to do, from the shared failure explanations. The original error stays one click away. */
export function FailureExplanationText({
  explanations,
  part = 'both'
}: {
  explanations: Explanation[];
  /** The cause alone ("what happened"), the action alone ("the fix"), or both in one sentence pair. */
  part?: 'cause' | 'action' | 'both';
}) {
  return explanations.map(({ id, cause, action, link }) => (
    <span className="mb-1.5 block" key={id}>
      {part !== 'action' && <WithCode text={cause} />} {part !== 'cause' && <WithCode text={action} />}
      {/* Where the cause and the action are two places, the link belongs to the action. */}
      {part !== 'cause' && link !== undefined && !link.url.startsWith('/') && (
        <>
          {' '}
          <a className="wizard-link" href={link.url} rel="noreferrer" target="_blank">
            {link.label}
          </a>
        </>
      )}
    </span>
  ));
}
