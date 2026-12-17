import { ResourceSolid } from '@stacktape/ui-react/isometric-diagram/resource-solid';
import clsx from 'clsx';
import type { CSSProperties } from 'react';
import { percent } from '../charts/numbers';
import { drawingId } from '../id';

export type Actor = {
  id: string;
  name: string;
  /** A resource type, or `user`, `computer`, `code`, `internet`. */
  type: string;
  mono?: boolean;
  detail?: string;
};

export type Message = {
  from: string;
  /** The same as `from` for something the actor does by itself. */
  to: string;
  text: string;
  /** A quieter line under the text. */
  detail?: string;
  /** `reply` answers an earlier message, `bad` is a failure, `on` the message the picture is about. */
  tone?: 'default' | 'on' | 'reply' | 'bad';
  /** The text is something typed or sent as it is: a request, a command, an event's name. */
  mono?: boolean;
};

/** A moment between messages in which time passes, or a heading for what follows. */
export type Pause = { pause: string };

export type SequenceProps = { actors: Actor[]; messages: Array<Message | Pause>; note?: string };

const Step = ({ message, number, actors }: { message: Message; number: number; actors: Actor[] }) => {
  const index = (id: string) => {
    const found = actors.findIndex((actor) => actor.id === id);
    if (found < 0) throw new Error(`Sequence: no actor "${id}"`);
    return found;
  };
  const [from, to] = [index(message.from), index(message.to)];
  const self = from === to;
  const left = Math.min(from, to);
  const last = actors.length - 1;
  // What an actor does by itself stands beside its line, on the side with more room.
  const before = self && from === last && last > 0;
  const span = self ? 1 : Math.abs(to - from);
  const style = {
    '--left': percent((self && before ? from - 0.5 : left + 0.5) / actors.length),
    '--width': percent(span / actors.length)
  } as CSSProperties;
  const { tone = 'default' } = message;
  return (
    <li
      className={clsx(
        'seq__step',
        `seq__step--${tone}`,
        self && 'seq__step--self',
        before && 'seq__step--before',
        to < from && 'seq__step--back'
      )}
    >
      <p className="seq__route">
        {actors[from]!.name}
        {!self && <i aria-hidden="true" />}
        {!self && actors[to]!.name}
      </p>
      <div className="seq__message" style={style}>
        <p className="seq__text">
          <span className={clsx('tape tape--count', tone === 'on' && 'tape--teal')}>{number}</span>
          <span>
            <b className={clsx(message.mono && 'seq__mono')}>{message.text}</b>
            {message.detail && <small>{message.detail}</small>}
          </span>
        </p>
        {!self && <i aria-hidden="true" className="seq__arrow" />}
      </div>
    </li>
  );
};

export function Sequence({ actors, messages, note }: SequenceProps) {
  const id = drawingId('seq', [actors, messages]);
  let number = 0;
  return (
    <div className="seq" style={{ '--seq-actors': actors.length } as CSSProperties}>
      <div className="seq__actors">
        {actors.map((actor) => (
          <div className="seq__actor" key={actor.id}>
            <ResourceSolid id={`${id}-${actor.id}`} resourceType={actor.type} size={72} />
            <p>
              <b className={clsx(actor.mono && 'seq__mono')}>{actor.name}</b>
              {actor.detail && <small>{actor.detail}</small>}
            </p>
          </div>
        ))}
      </div>
      <div className="seq__body">
        <div aria-hidden="true" className="seq__lines">
          {actors.map((actor) => (
            <i key={actor.id} />
          ))}
        </div>
        <ol className="seq__steps">
          {messages.map((message) => {
            if ('pause' in message) {
              return (
                <li className="seq__pause" key={message.pause}>
                  <span>{message.pause}</span>
                </li>
              );
            }
            number += 1;
            return <Step actors={actors} key={number} message={message} number={number} />;
          })}
        </ol>
      </div>
      {note && <p className="chart-note">{note}</p>}
    </div>
  );
}
