/* oxlint-disable react/no-array-index-key -- rendered once, at build time: nothing reorders. */
import type { CSSProperties } from 'react';
import type { DiffLine } from './types';

const SIGN = { add: '+', del: '-', on: ' ', same: ' ' };
/* Comments, strings, and the words of the language, in the docs' code colours. The rest keeps the line's own colour. */
const TOKENS =
  /(\/\/.*$|#.*$|'[^']*'|"[^"]*"|\b(?:return|const|new|import|export|default|from|true|false|if|await)\b)/g;
const tokenCss = (part: string) => {
  if (/^(?:\/\/|#)/.test(part)) return 'ig-code__comment';
  return /^['"]/.test(part) ? 'ig-code__string' : 'ig-code__word';
};

/** One line of `Code.astro`. */
export const CodeLine = ({ text, kind = 'same' }: DiffLine) => {
  // A wrapped line continues two characters in from where its own text starts.
  const style: CSSProperties & { '--ig-hang': string } = { '--ig-hang': `${text.search(/\S|$/) + 2}ch` };
  return (
    <code className={`ig-code__line ig-code__line--${kind}`} style={style} data-sign={SIGN[kind]}>
      {text.split(TOKENS).map((part, index) =>
        index % 2 ? (
          <span className={tokenCss(part)} key={index}>
            {part}
          </span>
        ) : (
          part
        )
      )}
    </code>
  );
};
