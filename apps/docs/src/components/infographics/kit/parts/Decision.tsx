import { ResourceSolid } from '@stacktape/ui-react/isometric-diagram/resource-solid';
import clsx from 'clsx';
import { drawingId } from '../id';

export type Choice = {
  name: string;
  /** A resource type, drawn beside the name. Leave it out when the choices are not resources. */
  type?: string;
  /** The name is a value typed in the config. */
  mono?: boolean;
  /** One short reason or fact. */
  detail?: string;
  href?: string;
};

export type Question = {
  /** A question the reader can answer about their own app, with yes or no. */
  ask: string;
  detail?: string;
  /** What to use when the answer is yes. */
  yes: Choice;
};

export type DecisionProps = {
  questions: Question[];
  /** What to use when every answer is no. */
  otherwise: Choice;
  note?: string;
};

const Pick = ({ choice, id }: { choice: Choice; id: string }) => (
  <div className={clsx('pick__choice', choice.mono && 'pick__choice--mono')}>
    {choice.type && <ResourceSolid id={id} resourceType={choice.type} size={56} />}
    <p>
      {choice.href ? <a href={choice.href}>{choice.name}</a> : <b>{choice.name}</b>}
      {choice.detail && <small>{choice.detail}</small>}
    </p>
  </div>
);

export function Decision({ questions, otherwise, note }: DecisionProps) {
  const id = drawingId('pick', questions);
  return (
    <div className="pick">
      <ol>
        {questions.map((question, index) => (
          <li key={question.ask}>
            <div className="pick__ask">
              <p>
                <b>{question.ask}</b>
                {question.detail && <small>{question.detail}</small>}
              </p>
            </div>
            <span className="pick__yes">Yes</span>
            <Pick choice={question.yes} id={`${id}-${index}`} />
            <span className="pick__no">No</span>
          </li>
        ))}
        <li className="pick__last">
          <Pick choice={otherwise} id={`${id}-last`} />
        </li>
      </ol>
      {note && <p className="chart-note">{note}</p>}
    </div>
  );
}
