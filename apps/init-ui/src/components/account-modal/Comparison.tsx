import { Tooltip } from '@stacktape/ui-react/tooltip';
import { useId, useState } from 'react';
import { BiCheck } from 'react-icons/bi';
import { GoQuestion } from 'react-icons/go';
import { useMediaQuery } from '../../workspace/use-media-query';
import { GROUPS, WORDS, type Cell, type Row } from './comparison-rows';
import './comparison.css';

/** The modal has no room for two columns: the same width as in `account-modal.css` and `comparison.css`. */
const STACKED = '(max-width: 1249px)';

const leftOutOfShort = GROUPS.flatMap(({ rows }) => rows).filter((row) => row.isStrongest !== true).length;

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

/** The row's name, with its detail behind a help mark that stays on the line of the last word. */
function RowLabel({ row: { label, detail } }: { row: Row }) {
  if (detail === undefined) return label;
  const lastWordAt = label.lastIndexOf(' ') + 1;
  return (
    <>
      {label.slice(0, lastWordAt)}
      <span className="w-compare-last-word">
        {label.slice(lastWordAt)}
        <Tooltip content={detail} maxWidth={280} placement="bottom">
          <button aria-label={`About ${label}`} className="w-info is-small" type="button">
            <GoQuestion aria-hidden size={14} />
          </button>
        </Tooltip>
      </span>
    </>
  );
}

/**
 * What an account adds, as a table beside the way without one: grouped rows, each a label and the cell of each way.
 * Beside the form each group's head is at its left. Over the form (a phone, a narrow window) only the strongest rows
 * show until the table is opened, so the form is not below a long table, and the heads are rows of their own.
 */
export function Comparison() {
  const [isOpened, setIsOpened] = useState(false);
  const isStacked = useMediaQuery(STACKED);
  const id = useId();
  const isShort = isStacked && !isOpened;
  return (
    <div className="w-modal-panel">
      <table className="w-compare" id={id}>
        <caption className="sr-only">{WORDS.caption}</caption>
        <thead>
          <tr>
            <td aria-hidden colSpan={isStacked ? 1 : 2} />
            <th className="is-account" scope="col">
              <span className="w-compare-tape">{WORDS.withAccount}</span>
            </th>
            <th scope="col">{WORDS.withoutAccount}</th>
          </tr>
        </thead>
        {GROUPS.map(({ head, icon: Icon, rows }) => {
          const headCell = (
            <th className="w-compare-group" rowSpan={isStacked ? 1 : rows.length} scope="rowgroup">
              <span>
                <Icon aria-hidden size={16} />
                {head}
              </span>
            </th>
          );
          return (
            <tbody key={head}>
              {isStacked && isOpened && (
                <tr>
                  {headCell}
                  {/* Empty, so the account's band runs unbroken from its head to the last row. */}
                  <td aria-hidden className="is-account" />
                  <td aria-hidden />
                </tr>
              )}
              {rows
                .filter((row) => !isShort || row.isStrongest === true)
                .map((row, index) => (
                  <tr className="w-compare-row" key={row.label}>
                    {!isStacked && index === 0 && headCell}
                    <th scope="row">
                      <RowLabel row={row} />
                    </th>
                    <td className="is-account">
                      <CellContent cell={row.account} />
                    </td>
                    <td>
                      <CellContent cell={row.without} />
                    </td>
                  </tr>
                ))}
            </tbody>
          );
        })}
      </table>
      {!isShort && <p className="w-compare-closing">{WORDS.closing}</p>}
      {isStacked && (
        <button
          aria-controls={id}
          aria-expanded={isOpened}
          className="w-link w-compare-toggle"
          onClick={() => setIsOpened(!isOpened)}
          type="button"
        >
          {isOpened ? WORDS.showFewer : WORDS.showMore(leftOutOfShort)}
        </button>
      )}
    </div>
  );
}
