import { ResourceSolid } from '@stacktape/ui-react/isometric-diagram/resource-solid';
import clsx from 'clsx';
import type { CSSProperties } from 'react';
import { drawingId } from '../id';

export type Option = {
  name: string;
  /** A resource type, drawn over the name. */
  type: string;
  /** When to take it, in one short sentence. */
  text: string;
  /** One answer per name in `facts`. `true` and `false` draw a tick and a dash. */
  facts: Array<string | boolean>;
  mono?: boolean;
  /** Draws the resource this many times: two zones, two copies. */
  copies?: number;
  /** The one to take when nothing else decides. */
  on?: boolean;
  href?: string;
};

export type CompareProps = {
  options: Option[];
  /** What the options are compared by: "Cost", "Longest run". The same for every option. */
  facts: string[];
  /** The label on the option that is `on`. */
  pick?: string;
  note?: string;
};

const Fact = ({ value }: { value: string | boolean }) => {
  if (typeof value === 'string') return <b>{value}</b>;
  return (
    <>
      <svg aria-hidden="true" className={clsx('compare__mark', value && 'compare__mark--yes')} viewBox="0 0 16 16">
        <path d={value ? 'M3 8.5l3.5 3.5L13 4.5' : 'M4 8h8'} />
      </svg>
      <span className="compare__said">{value ? 'Yes' : 'No'}</span>
    </>
  );
};

export function Compare({ options, facts, pick = 'Start here', note }: CompareProps) {
  const id = drawingId('compare', options);
  return (
    <div className="compare">
      <div
        className="compare__options"
        style={{ '--compare': options.length, '--facts': facts.length } as CSSProperties}
      >
        {options.map((option) => (
          <section className={clsx('compare__option', option.on && 'compare__option--on')} key={option.name}>
            <div className="compare__head">
              <ResourceSolid
                id={`${id}-${option.name}`}
                replicas={option.copies ? { min: option.copies, max: option.copies } : undefined}
                resourceType={option.type}
                size={84}
              />
              {option.on && <span className="tape tape--label tape--teal">{pick}</span>}
              <p className={clsx('compare__name', option.mono && 'compare__mono')}>
                {option.href ? <a href={option.href}>{option.name}</a> : option.name}
              </p>
              <p className="compare__text">{option.text}</p>
            </div>
            {facts.map((fact, index) => (
              <p className="compare__fact" key={fact}>
                <span>{fact}</span>
                <Fact value={option.facts[index] ?? false} />
              </p>
            ))}
          </section>
        ))}
      </div>
      {note && <p className="chart-note">{note}</p>}
    </div>
  );
}
