import { useId, useState } from 'react';
import { BiCheck } from 'react-icons/bi';
import type { WizardState } from '../../session';
import { useMediaQuery } from '../../workspace/use-media-query';
import { comparisonRows, WORDS, type Cell } from './comparison-rows';
import './comparison.css';

/** The modal has no room for two columns: the same width as in `account-modal.css` and `comparison.css`. */
const STACKED = '(max-width: 1249px)';

function CellContent({ cell }: { cell: Cell }) {
  if (cell === true) {
    return (
      <span className="w-compare-yes">
        <BiCheck aria-hidden size={20} />
        <span className="sr-only">{WORDS.yes}</span>
      </span>
    );
  }
  if (cell === false) {
    return (
      <span className="w-compare-no">
        <span aria-hidden>—</span>
        <span className="sr-only">{WORDS.no}</span>
      </span>
    );
  }
  return <span className="w-compare-words">{cell}</span>;
}

/**
 * What an account adds, as a table beside the way without one. Each row is a label, one quiet line that answers the
 * first question the label raises, and the cell of each way. The rows are this app's: what Stacktape costs for it, and
 * what it runs. Over the form (a phone, a narrow window) only the strongest rows show, without their lines, until the
 * table is opened, so the form is not below a long table.
 */
export function Comparison({ state }: { state: WizardState }) {
  const [isOpened, setIsOpened] = useState(false);
  const isStacked = useMediaQuery(STACKED);
  const id = useId();
  const isShort = isStacked && !isOpened;
  const rows = comparisonRows(state);
  const shown = isShort ? rows.filter((row) => row.isStrongest) : rows;
  return (
    <div className="w-modal-panel">
      <table className="w-compare" id={id}>
        <caption className="sr-only">{WORDS.caption}</caption>
        <thead>
          <tr>
            <td aria-hidden />
            <th className="is-account" scope="col">
              <span className="w-compare-tape">{WORDS.withAccount}</span>
            </th>
            <th scope="col">{WORDS.withoutAccount}</th>
          </tr>
        </thead>
        <tbody>
          {shown.map(({ key, label, line, account, without }) => (
            <tr className="w-compare-row" key={key}>
              <th scope="row">
                {label}
                {!isShort && <span className="w-compare-line">{line}</span>}
              </th>
              <td className="is-account">
                <CellContent cell={account} />
              </td>
              <td>
                <CellContent cell={without} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!isShort && WORDS.closing !== '' && <p className="w-compare-closing">{WORDS.closing}</p>}
      {isStacked && (
        <button
          aria-controls={id}
          aria-expanded={isOpened}
          className="w-link w-compare-toggle"
          onClick={() => setIsOpened(!isOpened)}
          type="button"
        >
          {isOpened ? WORDS.showFewer : WORDS.showMore(rows.filter((row) => !row.isStrongest).length)}
        </button>
      )}
    </div>
  );
}
