import { FINE_PRINT } from './features/words';
import { AskActions, ModalFrame, useModalParts, type LayoutProps } from './shared';
import './layout-a.css';

/** A. One column: the title, what the account gives, the small print, the form, the main button and the quiet way. */
export function LayoutA(props: LayoutProps) {
  const parts = useModalParts(props);
  return (
    <ModalFrame
      actions={<AskActions parts={parts} props={props} />}
      props={props}
      title={parts.askTitle}
      variant={props.variant}
    >
      {parts.isAtForm && (
        <div className="w-modal-a-intro">
          {props.features('compact')}
          {props.hasFinePrint && <p className="w-modal-fine">{FINE_PRINT}</p>}
        </div>
      )}
      {parts.steps(parts.actionSlot)}
    </ModalFrame>
  );
}
