type FeatureRow = {
  name: string;
  values: Record<string, string | boolean>;
};

export function FeatureComparisonTable({ columns, features }: { columns: string[]; features: FeatureRow[] }) {
  return (
    <div className="stp-table">
      <table>
        <thead>
          <tr>
            <th>Feature</th>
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
  if (value === true) {
    return (
      <span className="text-[var(--brand-teal)]" aria-label="Yes">
        &#10003;
      </span>
    );
  }
  if (value === false) {
    return (
      <span className="text-[var(--docs-faint)]" aria-label="No">
        &#10005;
      </span>
    );
  }
  if (value === undefined || value === null) {
    return <span className="text-[var(--docs-faint)]">—</span>;
  }
  return <span>{value}</span>;
};
