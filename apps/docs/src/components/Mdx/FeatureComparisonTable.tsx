import { Check, X } from 'react-feather';

type FeatureRow = {
  name: string;
  values: Record<string, string | boolean>;
};

export function FeatureComparisonTable({ columns, features }: { columns: string[]; features: FeatureRow[] }) {
  return (
    <div className="stp-table stp-table--compare">
      <table>
        <thead>
          <tr>
            <th aria-label="Feature" />
            {columns.map((col) => (
              <th key={col}>{col}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {features.map((feature) => (
            <tr key={feature.name}>
              <td>{feature.name}</td>
              {columns.map((col) => {
                const value = feature.values[col];
                return (
                  <td key={col}>
                    <CellValue value={value} />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const CellValue = ({ value }: { value: string | boolean | undefined }) => {
  if (typeof value === 'string') return value;
  if (value === undefined) return <span className="text-[var(--docs-faint)]">—</span>;
  const Mark = value ? Check : X;
  return (
    <span className={value ? 'text-[var(--brand-teal)]' : 'text-[var(--docs-faint)]'}>
      <Mark size={17} strokeWidth={2.25} aria-label={value ? 'Yes' : 'No'} />
    </span>
  );
};
