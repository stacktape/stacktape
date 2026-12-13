import { useId, type ReactNode } from 'react';
import { Expand } from './Expand';

/**
 * One of a few choices, each a sentence: a radio whose card also holds what picking it asks for, so the steps that
 * belong to an option open inside it. Cards with the same `name` are one group; put them in a `fieldset` with a
 * `legend`.
 */
export function ChoiceCard({
  name,
  value,
  label,
  description,
  isChecked,
  isDisabled = false,
  aside,
  footer,
  children,
  onSelect
}: {
  name: string;
  value: string;
  label: ReactNode;
  description?: ReactNode;
  isChecked: boolean;
  isDisabled?: boolean;
  /** At the end of the label's line: a spinner while the choice is being applied. */
  aside?: ReactNode;
  /** Always visible, also while the choice is disabled: how to make it available. */
  footer?: ReactNode;
  /** What picking it asks for. */
  children?: ReactNode;
  onSelect: () => void;
}) {
  const id = useId();
  return (
    <div className={`w-choice-card${isChecked ? ' is-checked' : ''}${isDisabled ? ' is-disabled' : ''}`}>
      <label className="stp-ui-radio" htmlFor={id}>
        <input
          checked={isChecked}
          className="stp-ui-radio__input"
          disabled={isDisabled}
          id={id}
          name={name}
          onChange={onSelect}
          type="radio"
          value={value}
        />
        <span aria-hidden="true" className="stp-ui-radio__control" />
        <span className="stp-ui-radio__content">
          <span className="w-choice-label">{label}</span>
          {description !== undefined && <span className="stp-ui-radio__description">{description}</span>}
        </span>
        {aside !== undefined && <span className="w-choice-aside">{aside}</span>}
      </label>
      {footer !== undefined && <div className="w-choice-footer">{footer}</div>}
      {children !== undefined && (
        <Expand isOpen={isChecked}>
          <div className="w-choice-body">{children}</div>
        </Expand>
      )}
    </div>
  );
}
