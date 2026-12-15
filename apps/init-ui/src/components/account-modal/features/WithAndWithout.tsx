import { BiCheck } from 'react-icons/bi';
import type { FeaturesProps } from './scene';
import { COMPARISON, type Cell } from './words';

const cellOf = (cell: Cell) =>
  cell === true ? (
    <span className="w-compare-yes">
      <BiCheck aria-hidden size={20} />
      <span className="sr-only">✓</span>
    </span>
  ) : cell === false ? (
    <span className="w-compare-no">—</span>
  ) : (
    cell
  );

/**
 * 5. The two ways side by side in a small table, the account's column marked: the first rows are what both give, then
 * what only the account does, what Stacktape can reach in the AWS account, and the price.
 */
export function WithAndWithout({ density }: Pick<FeaturesProps, 'density'>) {
  const [withAccount, without] = COMPARISON.heads;
  return (
    <table className={`w-compare is-${density}`}>
      <thead>
        <tr>
          <td aria-hidden />
          <th className="is-picked" scope="col">
            {withAccount}
          </th>
          <th scope="col">{without}</th>
        </tr>
      </thead>
      <tbody>
        {COMPARISON.rows.map(([label, withOne, withoutOne]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td className="is-picked">{cellOf(withOne)}</td>
            <td>{cellOf(withoutOne)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
