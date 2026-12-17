import { ResourceSolid } from '@stacktape/ui-react/isometric-diagram/resource-solid';
import { AwsZoneIcon } from '@stacktape/ui-react/resource-icon/aws-zone-icon';
import clsx from 'clsx';
import type { CSSProperties } from 'react';
import { drawingId } from '../id';

export type Lane = {
  name: string;
  /** What is drawn before the name: a resource type, or `user`, `internet`, `computer`, `code`, `api`. */
  type: string;
  detail?: string;
  /** One per gate: `true` where the lane is checked, `false` where it passes. */
  checks?: boolean[];
  /** A few words on the line: what happens on the way. Beside the line of a lane that stays. */
  label?: string;
  /** What arrives. With neither this nor `checks` the lane stops at the edge of `from`. */
  to?: string;
  toDetail?: string;
  /** It starts outside `from`. These lanes come last. */
  outside?: boolean;
  /** It ends outside `to`. These lanes come after all others. */
  elsewhere?: boolean;
  /** Happens only sometimes. */
  dashed?: boolean;
  /** The lane the picture is about. */
  on?: boolean;
};

type Place = {
  name: string;
  note?: string;
  /** An AWS account, with the icon AWS gives it. */
  account?: boolean;
  /** One resource that every lane leads to, in the middle of the place. */
  type?: string;
};

export type LanesProps = {
  lanes: Lane[];
  /** Where the lanes start and where they lead, each a floor under its ends. */
  from?: Place;
  to: Place;
  /** What stands across the lanes, in order. */
  gates?: Array<{ name: string; detail?: string }>;
};

const NO_GATES: NonNullable<LanesProps['gates']> = [];

const stays = (lane: Lane) => !lane.checks && !lane.to;

const rows = (from: number, to: number): CSSProperties => ({ gridRow: `${from} / ${to}` });

const PlaceName = ({ place, row, side }: { place: Place; row: number; side: 'from' | 'to' }) => (
  <p className={`lanes__place lanes__place--${side}`} style={{ gridRow: row }}>
    {place.account && <AwsZoneIcon size={18} zone="account" />}
    <b>{place.name}</b>
    {place.note && <span>{place.note}</span>}
  </p>
);

const Gate = ({ name, checked }: { name: string; checked: boolean }) => (
  <span className={clsx('lanes__gate', checked && 'lanes__gate--checked')}>
    <svg aria-hidden="true" viewBox="0 0 16 16">
      <path d={checked ? 'M3 8.5l3.5 3.5L13 4.5' : 'M4 8h8'} />
    </svg>
    <em>{name}</em>
  </span>
);

/**
 * Several ways from one place to another, one under the other, and what stands across them: which data leaves an
 * account and which stays, which checks a change meets on each way to production. It answers "what gets through", which
 * an `Architecture` drawing with many links to one resource cannot show.
 */
export function Lanes({ lanes, from, to, gates = NO_GATES }: LanesProps) {
  const id = drawingId('lanes', { lanes, gates });
  const staying = lanes.filter(stays).length;
  // The name of `to` takes a row of its own under the lanes that never get there.
  const rowOf = (index: number) => index + 2 + (staying > 0 && index >= staying ? 1 : 0);
  const end = rowOf(lanes.length - 1) + 1;
  const firstRow = (match: (lane: Lane) => boolean | undefined) => {
    const index = lanes.findIndex(match);
    return index === -1 ? end : rowOf(index);
  };
  const toRow = staying > 0 ? staying + 2 : 1;
  const toEnd = firstRow((lane) => lane.elsewhere);
  return (
    <div
      className={clsx('lanes', gates.length > 0 && 'lanes--gates')}
      style={{ '--gates': Math.max(gates.length, 1) } as CSSProperties}
    >
      {from && (
        <div
          className="lanes__floor lanes__floor--from"
          style={rows(
            1,
            firstRow((lane) => lane.outside)
          )}
        />
      )}
      <div className="lanes__floor lanes__floor--to" style={rows(toRow, toEnd)} />
      {from && <PlaceName place={from} row={1} side="from" />}
      <PlaceName place={to} row={toRow} side="to" />
      {gates.map((gate, index) => (
        <div className="lanes__post" key={gate.name} style={{ gridColumn: index + 3, ...rows(1, end) }}>
          <b>{gate.name}</b>
          {gate.detail && <span>{gate.detail}</span>}
        </div>
      ))}
      {to.type && (
        <div className="lanes__target" style={rows(toRow + 1, toEnd)}>
          <ResourceSolid id={`${id}-target`} resourceType={to.type} size={92} />
        </div>
      )}
      {lanes.map((lane, index) => (
        <div
          className={clsx('lanes__lane', stays(lane) && 'lanes__lane--stays', lane.on && 'lanes__lane--on')}
          key={lane.name}
          style={{ '--row': rowOf(index) } as CSSProperties}
        >
          <div className="lanes__source">
            <ResourceSolid id={`${id}-${lane.name}`} resourceType={lane.type} size={52} />
            <p>
              <b>{lane.name}</b>
              {lane.detail && <span>{lane.detail}</span>}
              {lane.label && lane.to && <span className="lanes__aside">{lane.label}</span>}
            </p>
          </div>
          <i className={clsx('lanes__line', lane.dashed && 'lanes__line--dashed')} />
          {lane.label && <span className="lanes__label">{lane.label}</span>}
          {gates.map((gate, gateIndex) => (
            <div className="lanes__check" key={gate.name} style={{ '--gate': gateIndex + 3 } as CSSProperties}>
              <Gate checked={lane.checks?.[gateIndex] ?? false} name={gate.name} />
            </div>
          ))}
          {lane.to && (
            <p className="lanes__arrives">
              <b>{lane.to}</b>
              {lane.toDetail && <span>{lane.toDetail}</span>}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
