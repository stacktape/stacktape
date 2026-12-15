import { ResourceSolid } from '@stacktape/ui-react/isometric-diagram/resource-solid';
import clsx from 'clsx';
import type { CSSProperties } from 'react';
import { drawingId } from '../id';

export type ScaleStep = {
  /** The load: "Night, no requests", "1,000 requests a second". */
  load: string;
  /** How many run. */
  copies: number;
  /** What they are called at this step, or what it costs: "asleep", "$41 a month". */
  detail?: string;
  on?: boolean;
};

export type ScaleProps = {
  /** The resource type that scales. */
  type: string;
  /** What one copy is called: "container", "instance". */
  unit: string;
  steps: ScaleStep[];
  /** More than one kind needs the plural. `unit` with an s when left out. */
  units?: string;
  note?: string;
};

/** More copies than this are drawn as this many, with `+17` on them for the rest. */
const DRAWN = 8;
const PER_ROW = 2;

export function Scale({ type, unit, units = `${unit}s`, steps, note }: ScaleProps) {
  const id = drawingId('scale', [type, steps]);
  const rows = Math.ceil(Math.min(DRAWN, Math.max(...steps.map((step) => step.copies))) / PER_ROW);
  return (
    <div className="scale" style={{ '--scale-rows': rows, '--scale-steps': steps.length } as CSSProperties}>
      <ol className={clsx('scale__steps', steps.length > 3 && 'scale__steps--many')}>
        {steps.map((step) => (
          <li className={clsx(step.on && 'scale__on')} key={step.load}>
            <div aria-hidden="true" className={clsx('scale__stand', step.copies === 1 && 'scale__stand--one')}>
              {step.copies === 0 && <i className="scale__none" />}
              {Array.from({ length: Math.min(step.copies, DRAWN) }, (_, copy) => (
                <ResourceSolid id={`${id}-${step.load}-${copy}`} key={copy} resourceType={type} size={64} />
              ))}
              {step.copies > DRAWN && <span className="scale__more">+{step.copies - DRAWN}</span>}
            </div>
            <div className="scale__text">
              <p className="scale__load">{step.load}</p>
              <p className="scale__count">
                <b>{step.copies.toLocaleString('en-US')}</b> {step.copies === 1 ? unit : units}
              </p>
              {step.detail && <p className="scale__detail">{step.detail}</p>}
            </div>
          </li>
        ))}
      </ol>
      {note && <p className="chart-note">{note}</p>}
    </div>
  );
}
