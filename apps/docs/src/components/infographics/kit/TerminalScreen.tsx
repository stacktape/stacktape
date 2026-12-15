/* oxlint-disable react/no-array-index-key -- rendered once, at build time: nothing reorders. */
import type { CSSProperties } from 'react';
import { LuChevronRight } from 'react-icons/lu';
import type { Line, Session } from './terminal-session';

const lineCss = ({ kind, table, mark, continued }: Line) =>
  [
    'term__line',
    `term__line--${kind}`,
    table && 'term__line--table',
    mark && 'term__line--mark',
    continued && 'term__line--continued'
  ]
    .filter(Boolean)
    .join(' ');

/* A wrapped line goes on under its own first word. */
const hangStyle = (hang: number): CSSProperties & { '--hang': string } => ({ '--hang': `${hang}ch` });

const Lines = ({ lines }: { lines: Line[] }) =>
  lines.map((line, index) => (
    <p className={lineCss(line)} style={line.hang ? hangStyle(line.hang) : undefined} key={index}>
      {line.kind === 'command' && <i className="term__prompt">{line.continued ? '  ' : '$ '}</i>}
      {line.spans.map(({ text, css }, spanIndex) => (
        <span className={css} key={spanIndex}>
          {text}
        </span>
      ))}
    </p>
  ));

/**
 * What a terminal shows: the session's lines, with the folded stretches closed. On a page (`live`) it ends in the next
 * prompt with its cursor, and takes focus so that wide tables scroll with the keyboard. See `Terminal.astro`.
 */
export const TerminalScreen = ({ blocks, commands, live }: Session & { live: boolean }) => (
  <div className="term__screen" {...(live && { tabIndex: 0, role: 'group', 'aria-label': 'Terminal' })}>
    {blocks.map(({ label, lines }, index) =>
      label ? (
        <details className="term__fold" key={index}>
          <summary>
            <LuChevronRight size={14} />
            <span>{label}</span>
            <i>{lines.length} lines</i>
          </summary>
          <Lines lines={lines} />
        </details>
      ) : (
        <Lines lines={lines} key={index} />
      )
    )}
    {live && commands.length > 0 && (
      <p className="term__line term__next" aria-hidden="true">
        <i className="term__prompt">$</i> <i className="term__cursor" />
      </p>
    )}
  </div>
);
