import type { Status as Props } from '../types';
import './console.css';

/**
 * A state as the Console shows it: a round dot and the Console's own word (`Deployed`, `Open`, `Asleep`) in the state's
 * colour. A good state keeps the text's colour, so only what needs attention stands out.
 */
export const Status = ({ tone, text }: Props) => (
  <span className={`cs-status cs-status--${tone}`}>
    <i className={`cs-dot cs-dot--${tone} brand-round`} />
    {text}
  </span>
);
