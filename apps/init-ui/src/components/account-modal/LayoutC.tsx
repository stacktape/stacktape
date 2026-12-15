import { Button } from '@stacktape/ui-react/button';
import { useState } from 'react';
import { BiCheck } from 'react-icons/bi';
import { TbTerminal2 } from 'react-icons/tb';
import { ChoiceCard } from '../ChoiceCard';
import { FINE_PRINT } from './features/words';
import { ActionSlot, ModalFrame, StepButtons, useModalParts, type LayoutProps } from './shared';
import './layout-c.css';

const TITLE = 'How do you want to deploy?';

/** The two ways to deploy the cards offer. */
type DeployWay = 'account' | 'no-account';

/**
 * C. The two ways as cards, the account's chosen when it opens and marked "Recommended". The account card holds what
 * the account gives and, under a hairline, the sign-up (or sign-in) form; the other one is quieter and holds its two
 * points. One button at the bottom deploys the way chosen.
 */
export function LayoutC(props: LayoutProps) {
  const { stage, isOpen, isLocked, onDeploy } = props;
  const parts = useModalParts(props);
  const [way, setWay] = useState<DeployWay>('account');
  // Each opening starts at the account.
  if (!isOpen && way !== 'account') setWay('account');
  const { step, isAtForm, isAtCode } = parts;
  // A sign-in past the form (the Console's page in a new tab, an organization to choose) is the account's way.
  const chosen = step !== undefined && !isAtForm && !isAtCode ? 'account' : way;
  const actions = (
    <>
      <ActionSlot parts={parts} />
      {chosen === 'no-account' && !isAtCode ? (
        <Button disabled={isLocked} onClick={() => onDeploy(true)} variant="primary">
          {`Deploy to ${stage} without an account`}
        </Button>
      ) : (
        <StepButtons parts={parts} props={props} />
      )}
    </>
  );
  return (
    <ModalFrame actions={actions} props={props} title={isAtCode ? 'Confirm your email' : TITLE} variant={props.variant}>
      {isAtCode ? (
        parts.steps(parts.actionSlot)
      ) : (
        <fieldset className="w-choice-cards w-modal-c-ways">
          <legend className="sr-only">{TITLE}</legend>
          <ChoiceCard
            isChecked={chosen === 'account'}
            isDisabled={isLocked}
            label={
              <span className="w-modal-c-label">
                With a Stacktape account
                <span className="w-tape w-modal-c-tag">Recommended</span>
              </span>
            }
            name="deploy-way"
            onSelect={() => setWay('account')}
            value="account"
          >
            <div className="w-modal-c-gives">
              {props.features('compact')}
              {props.hasFinePrint && <p className="w-modal-fine">{FINE_PRINT}</p>}
            </div>
            {parts.steps(chosen === 'account' ? parts.actionSlot : null)}
          </ChoiceCard>
          <ChoiceCard
            aside={
              <span aria-hidden className="w-modal-c-icon">
                <TbTerminal2 />
              </span>
            }
            description={
              <span className="w-modal-c-points">
                {['Same AWS resources; Stacktape gets no access', 'Add an account later without redeploying'].map(
                  (item) => (
                    <span key={item}>
                      <BiCheck aria-hidden size={16} />
                      {item}
                    </span>
                  )
                )}
              </span>
            }
            isChecked={chosen === 'no-account'}
            isDisabled={isLocked}
            label="Without a Stacktape account"
            name="deploy-way"
            onSelect={() => setWay('no-account')}
            value="no-account"
          />
        </fieldset>
      )}
    </ModalFrame>
  );
}
