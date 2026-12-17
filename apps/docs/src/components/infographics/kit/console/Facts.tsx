import type { Status as StatusData } from '../types';
import { Status } from './Status';
import './console.css';

type Props = { facts: ReadonlyArray<{ label: string; value?: string; mono?: boolean; status?: StatusData }> };

/** Key facts: a quiet name and its value, one under the other, as on the Console's detail pages. */
export const Facts = ({ facts }: Props) => (
  <dl className="cs-facts">
    {facts.map(({ label, value, mono, status }) => (
      <div key={label}>
        <dt>{label}</dt>
        <dd className={mono ? 'cs-mono' : undefined}>
          {status && <Status {...status} />}
          {value}
        </dd>
      </div>
    ))}
  </dl>
);
