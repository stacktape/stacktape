/* oxlint-disable react/no-array-index-key -- rendered once, at build time: nothing reorders. */
import './console.css';

type Slice = number | { lines: number; errors?: number; warnings?: number };
type Props = { bars: readonly Slice[]; labels: readonly string[] };

/**
 * The log viewer's timeline: how many lines were written in each slice of the window, with errors (red) and warnings
 * (amber) on top of the grey. `bars` are the slices from left to right; `labels` the times under them.
 */
export const LogTimeline = ({ bars, labels }: Props) => {
  const slices = bars.map((bar) => ({ errors: 0, warnings: 0, ...(typeof bar === 'number' ? { lines: bar } : bar) }));
  const peak = Math.max(...slices.map(({ lines }) => lines));
  return (
    <div className="cs-timeline">
      <p className="cs-timeline__bars">
        {slices.map(({ lines, errors, warnings }, index) => (
          <i style={{ blockSize: `${Math.round((lines / peak) * 100)}%` }} key={index}>
            {errors > 0 && <b className="cs-timeline__error" style={{ flexGrow: errors }} />}
            {warnings > 0 && <b className="cs-timeline__warn" style={{ flexGrow: warnings }} />}
            <b style={{ flexGrow: lines - errors - warnings }} />
          </i>
        ))}
      </p>
      <p className="cs-timeline__axis">
        {labels.map((label) => (
          <span key={label}>{label}</span>
        ))}
      </p>
    </div>
  );
};
