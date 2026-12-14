import { BiCheck } from 'react-icons/bi';
import { AskActions, ModalFrame, useModalParts, type AccountModalProps } from './shared';
import './version-d.css';

const TITLE = 'How do you want to deploy?';

/** A cell: a yes, a no, or a word. */
type Cell = boolean | string;

const ROWS: Array<[string, Cell, Cell]> = [
  ['Same app and AWS resources', true, true],
  ['Console: logs, metrics, costs', true, false],
  ['Git deploys and history', true, false],
  ['Email help on failed deploys', true, false],
  ['Stacktape access to AWS', 'One IAM role', 'None'],
  ['Stacktape price (by AWS spend)', 'Free up to $200/mo', 'Free']
];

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

/** D. The two ways side by side in a small table, the account's column marked; its form under it. */
export function VersionD(props: AccountModalProps) {
  const parts = useModalParts(props);
  const title = parts.isAtCode ? 'Confirm your email' : parts.hasAccount ? 'Sign in to Stacktape' : TITLE;
  return (
    <ModalFrame actions={<AskActions parts={parts} props={props} />} props={props} title={title} version="d">
      {parts.isAtForm && (
        <table className="w-compare">
          <thead>
            <tr>
              <td aria-hidden />
              <th className="is-picked" scope="col">
                With an account
              </th>
              <th scope="col">Without an account</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(([label, withAccount, without]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td className="is-picked">{cellOf(withAccount)}</td>
                <td>{cellOf(without)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {parts.steps(parts.actionSlot)}
    </ModalFrame>
  );
}
