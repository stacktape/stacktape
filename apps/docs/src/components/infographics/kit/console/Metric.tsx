import { areaPaths } from './chart';
import './console.css';

type Props = {
  label: string;
  value: string;
  values: number[];
  tone?: 'default' | 'error';
  deployAt?: number;
};

/**
 * One figure with its chart, as in the stage page's "Last 24 hours": the label, the number, and its course as a teal
 * line over a fading fill. `deployAt` (0 to 1) draws the dashed line of a deploy. Put several in a `.cs-metrics` row.
 */
export const Metric = ({ label, value, values, tone = 'default', deployAt }: Props) => {
  const max = tone === 'error' ? Math.max(...values, 8) : undefined;
  const { line, area } = areaPaths(values, { width: 130, height: 40, max });
  const fill = `cs-fill-${tone}`;
  return (
    <div className={`cs-metric${tone === 'error' ? ' cs-metric--error' : ''}`}>
      <p>
        <span>{label}</span>
        <b>{value}</b>
      </p>
      <svg viewBox="0 0 130 40" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id={fill} x2="0" y2="1">
            <stop stopColor="currentColor" stopOpacity="0.34" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0.04" />
          </linearGradient>
        </defs>
        <path d={area} fill={`url(#${fill})`} />
        <path d={line} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        {deployAt !== undefined && (
          <path className="cs-metric__deploy" d={`M${130 * deployAt} 0V40`} vectorEffect="non-scaling-stroke" />
        )}
      </svg>
    </div>
  );
};
