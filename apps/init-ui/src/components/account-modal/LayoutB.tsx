import { useMediaQuery } from '../../workspace/use-media-query';
import { FINE_PRINT } from './features/words';
import { ActionSlot, ModalFrame, SkipLink, StepButtons, useModalParts, type LayoutProps } from './shared';
import './layout-b.css';

const STACKED = '(max-width: 960px)';

/**
 * B. Two columns: what the account gives fills the left as a panel of its own, at its roomiest; the title, the small
 * print, the form, the main button and the quiet way are on the right.
 */
export function LayoutB(props: LayoutProps) {
  const parts = useModalParts(props);
  // Where there is no room for two columns, the panel goes over the form as a band.
  const isStacked = useMediaQuery(STACKED);
  return (
    <ModalFrame props={props} title={parts.askTitle} variant={props.variant}>
      <div className="w-modal-b-panel">{props.features(isStacked ? 'compact' : 'roomy')}</div>
      <div className="w-modal-b-main">
        {parts.isAtForm && props.hasFinePrint && <p className="w-modal-fine">{FINE_PRINT}</p>}
        {parts.steps(parts.actionSlot)}
        <div className="w-modal-b-actions">
          <ActionSlot parts={parts} />
          <StepButtons parts={parts} props={props} />
          {!parts.isAtCode && <SkipLink props={props} />}
        </div>
      </div>
    </ModalFrame>
  );
}
