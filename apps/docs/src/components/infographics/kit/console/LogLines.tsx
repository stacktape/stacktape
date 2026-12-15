import { LuChevronRight } from 'react-icons/lu';
import './console.css';

type LogLine = { time: string; level?: 'info' | 'warn' | 'error'; request?: string; text: string; platform?: boolean };
type Props = { lines: readonly LogLine[]; head?: boolean };

const lineCss = ({ level, platform }: LogLine) =>
  ['cs-log', level && `cs-log--${level}`, platform && 'cs-log--platform'].filter(Boolean).join(' ');

/**
 * The lines of the Console's log viewer: time, level, request and message, in the mono face. An `error` or `warn` line
 * has its tint and the arrow that opens it; `platform` lines (what Lambda adds) are grey. Times are `16:41:42.289`.
 */
export const LogLines = ({ lines, head = true }: Props) => (
  <div className="cs-logs">
    {head && (
      <p className="cs-log cs-log--head">
        <i />
        <span>Time (local)</span>
        <span>Level</span>
        <span>Request</span>
        <span>Message</span>
      </p>
    )}
    {lines.map((line) => (
      <p className={lineCss(line)} key={`${line.time} ${line.text}`}>
        <i>{(line.level === 'warn' || line.level === 'error') && <LuChevronRight size={13} />}</i>
        <time>{line.time}</time>
        <span className="cs-log__level">{line.level}</span>
        <span className="cs-log__request">{line.request}</span>
        <span className="cs-log__text">{line.text}</span>
      </p>
    ))}
  </div>
);
