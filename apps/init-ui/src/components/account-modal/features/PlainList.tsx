import type { FeaturesProps } from './scene';
import { POINTS } from './words';

/**
 * 1. The three lead features as points, no pictures: a numeral, a label and one line each. A column in a panel of its
 * own, three columns side by side over the form. On a phone, the versions with pictures show these
 * words instead.
 */
export function PlainList({ density }: Pick<FeaturesProps, 'density'>) {
  return (
    <ol className={`w-feat-list is-${density}`}>
      {POINTS.map(({ label, line }, index) => (
        <li key={label}>
          <span aria-hidden className="w-feat-list-mark">
            {String(index + 1).padStart(2, '0')}
          </span>
          <strong>{label}</strong>
          {line !== '' && <span>{line}</span>}
        </li>
      ))}
    </ol>
  );
}
