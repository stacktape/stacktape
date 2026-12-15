/* oxlint-disable react/no-array-index-key -- rendered once, at build time: nothing reorders. */
import { ResourceIcon } from '@stacktape/ui-react/resource-icon';
import type { CSSProperties } from 'react';
import type { IconType } from 'react-icons';
import { LuChevronRight } from 'react-icons/lu';
import type { Status as StatusData } from '../types';
import { Status } from './Status';
import './console.css';

type Column = {
  label: string;
  /** A grid track, such as `minmax(0, 1.4fr)` or `6rem`. */
  width?: string;
  phoneWidth?: string;
  /** Numbers stand at the right. */
  align?: 'end';
  /** Only where there is room: a phone leaves this column out. */
  wide?: boolean;
};

/** A cell: plain text, or text with what the Console puts around it. */
type Cell =
  | string
  | {
      text?: string;
      /** Quiet text after it on the same line: `4m ago`, `12× its normal`. */
      after?: string;
      /** Quiet text right behind it: the `/month` of `$186/month`. */
      unit?: string;
      /** Quiet text under it. */
      detail?: string;
      /** Show the whole text on as many lines as it needs. Without it a long text is cut, as in the Console. */
      wrap?: boolean;
      /** A Stacktape resource type (`web-service`), drawn with its AWS icon in colour. */
      icon?: string;
      /** Any other icon, from `react-icons`. */
      glyph?: IconType;
      status?: StatusData;
      /** The state goes under the text: what the text names has a problem. */
      statusUnder?: boolean;
      /** Several states side by side: a project's stages. */
      states?: readonly StatusData[];
      strong?: boolean;
      mono?: boolean;
      tone?: 'warn' | 'error' | 'on';
      /** Its part of the whole, 0 to 1: a thin bar with the percentage. */
      share?: number;
      /** Underlined, as a link in a table. */
      link?: boolean;
    };

type Row = {
  cells: readonly Cell[];
  /** The row the picture is about. */
  on?: boolean;
  quiet?: boolean;
};

type Props = {
  columns: ReadonlyArray<string | Column>;
  rows: ReadonlyArray<Row | Row['cells']>;
  /** Rows end in the arrow that says they open. */
  opens?: boolean;
};

const names = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ') || undefined;

const Share = ({ part }: { part: number }) => {
  const percent = `${Math.round(part * 100)}%`;
  const style: CSSProperties & Record<`--${string}`, string> = { '--cs-part': percent };
  return (
    <p className="cs-share" style={style}>
      <i />
      {percent}
    </p>
  );
};

const CellContent = ({ cell }: { cell: Cell }) => {
  const {
    text,
    after,
    detail,
    icon,
    glyph: Glyph,
    status,
    statusUnder,
    states,
    strong,
    mono,
    tone,
    link,
    wrap,
    unit,
    share
  } = typeof cell === 'string' ? { text: cell } : cell;
  const afterText = after && <span className="cs-after">{after}</span>;
  const state = status && (
    <p>
      <Status {...status} />
      {afterText}
    </p>
  );
  return (
    <>
      {(icon || Glyph) && (
        <span className="cs-cell__icon">
          {icon && <ResourceIcon resourceType={icon} size={20} />}
          {Glyph && <Glyph size={17} />}
        </span>
      )}
      <div className="cs-cell__text">
        {!statusUnder && state}
        {states && (
          <p className="cs-cell__states">
            {states.map((each) => (
              <Status {...each} key={each.text} />
            ))}
          </p>
        )}
        {share !== undefined && <Share part={share} />}
        {text && (
          <p
            className={names(
              wrap && 'cs-cell--wrap',
              strong && 'cs-strong',
              mono && 'cs-mono',
              tone && `cs-tone--${tone}`
            )}
          >
            {link ? <u>{text}</u> : text}
            {unit && <span className="cs-unit">{unit}</span>}
            {!status && afterText}
          </p>
        )}
        {statusUnder && state}
        {detail && <p className={names('cs-cell__detail', wrap && 'cs-cell__detail--wrap')}>{detail}</p>}
      </div>
    </>
  );
};

/**
 * A Console table: quiet column names, rows parted by hairlines, names in strong text with their detail under them.
 * A cell is text, or an object: a resource with its icon, a state with its dot, a number.
 *
 * `width` of a column is a grid track (`1fr`, `6rem`); columns share the room equally without it. On a phone only the
 * columns without `wide: true` stay, so mark every column the picture can do without.
 */
export const Table = ({ opens = false, ...props }: Props) => {
  const columns = props.columns.map((column): Column => (typeof column === 'string' ? { label: column } : column));
  const rows = props.rows.map((row): Row => ('cells' in row ? row : { cells: row }));
  const tracks = columns.map(({ width = 'minmax(0, 1fr)' }) => width);
  const phoneTracks = columns
    .filter(({ wide }) => !wide)
    .map(({ width = 'minmax(0, 1fr)', phoneWidth = width }) => phoneWidth);
  const style: CSSProperties & Record<`--${string}`, string> = {
    '--cs-cols': [...tracks, ...(opens ? ['1rem'] : [])].join(' '),
    '--cs-cols-phone': phoneTracks.join(' ')
  };
  const cellCss = columns.map(({ align, wide }) =>
    names('cs-cell', align === 'end' && 'cs-cell--end', wide && 'cs-cell--wide')
  );
  return (
    <div className="cs-table" style={style}>
      <div className="cs-table__row cs-table__row--head">
        {columns.map(({ label }, index) => (
          <p className={cellCss[index]} key={label}>
            {label}
          </p>
        ))}
      </div>
      {rows.map(({ cells, on, quiet }, rowIndex) => (
        <div
          className={names('cs-table__row', on && 'cs-table__row--on', quiet && 'cs-table__row--quiet')}
          key={rowIndex}
        >
          {cells.map((cell, index) => (
            <div className={cellCss[index]} key={index}>
              <CellContent cell={cell} />
            </div>
          ))}
          {opens && (
            <i className="cs-table__open">
              <LuChevronRight size={15} />
            </i>
          )}
        </div>
      ))}
    </div>
  );
};
