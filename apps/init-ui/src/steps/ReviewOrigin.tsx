import { Fragment } from 'react';
import type { WizardState } from '../session';
import { withCode } from './deploy/Notes';
import { buildOf, originOf, type Phrase } from './review-origin';
import './review-origin.css';

type Resource = { type: string; properties: Record<string, unknown> };

/** Beside a resource's name, quieter than it: "from `compose.yml`", "built from `frontend/`", "added by Stacktape". */
export function OriginHint({ phrase }: { phrase: Phrase }) {
  return (
    <span className="rv-origin">
      {phrase.text}
      {phrase.code !== undefined && (
        <>
          {' '}
          <code>{phrase.code}</code>
        </>
      )}
    </span>
  );
}

/** At the top of an opened resource: why it is there, with the line of the project that shows it, and its code's build. */
export function OriginDetails({ state, name, resource }: { state: WizardState; name: string; resource: Resource }) {
  const { reason, citation } = originOf(state, name, resource);
  const build = buildOf(resource);
  if (reason === undefined && build === undefined) return null;
  const parts = [
    ...(reason === undefined
      ? []
      : [
          {
            title: "Why it's here",
            body: (
              <>
                <p>{reason}</p>
                {citation !== undefined && (
                  <p className="rv-why-line" title={`${citation.file}:${citation.line}`}>
                    <span className="rv-why-file">
                      {citation.file}:{citation.line}
                    </span>
                    <code>{citation.quote}</code>
                  </p>
                )}
              </>
            )
          }
        ]),
    ...(build === undefined ? [] : [{ title: "How it's built", body: <p>{withCode(build.about)}</p> }])
  ];
  return (
    <div className="rv-why">
      {parts.map((part) => (
        <Fragment key={part.title}>
          <h3 className="rv-group-title">{part.title}</h3>
          {part.body}
        </Fragment>
      ))}
    </div>
  );
}
