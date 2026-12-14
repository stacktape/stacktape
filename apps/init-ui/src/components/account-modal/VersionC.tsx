import { Button } from '@stacktape/ui-react/button';
import { useState } from 'react';
import { BiCheck } from 'react-icons/bi';
import { TbLayoutDashboard, TbTerminal2 } from 'react-icons/tb';
import { ChoiceCard } from '../ChoiceCard';
import { ActionSlot, FINE_PRINT, ModalFrame, StepButtons, useModalParts, type AccountModalProps } from './shared';
import './version-c.css';

const TITLE = 'How do you want to deploy?';

/** The two ways to deploy the cards offer. */
type DeployWay = 'account' | 'no-account';

/**
 * C. The two ways as cards, the account's chosen when it opens. The account card holds the sign-up (or sign-in) form;
 * the other one is quieter and holds nothing more. One button at the bottom deploys the way chosen.
 */
export function VersionC(props: AccountModalProps) {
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
    <ModalFrame actions={actions} props={props} title={isAtCode ? 'Confirm your email' : TITLE} version="c">
      {isAtCode ? (
        parts.steps(parts.actionSlot)
      ) : (
        <fieldset className="w-choice-cards w-modal-c-ways">
          <legend className="sr-only">{TITLE}</legend>
          <ChoiceCard
            aside={
              <span aria-hidden className="w-modal-c-icon is-brand">
                <TbLayoutDashboard />
              </span>
            }
            description={
              <span className="w-modal-c-detail">
                <Points
                  items={[
                    'Console: logs, metrics, costs, deploy history',
                    'Deploy from Git pushes',
                    'Email help if a deploy fails'
                  ]}
                />
                <span className="w-modal-fine">{FINE_PRINT}</span>
              </span>
            }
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
            {parts.steps(chosen === 'account' ? parts.actionSlot : null)}
          </ChoiceCard>
          <ChoiceCard
            aside={
              <span aria-hidden className="w-modal-c-icon">
                <TbTerminal2 />
              </span>
            }
            description={
              <span className="w-modal-c-detail">
                <Points
                  items={['Same AWS resources; Stacktape gets no access', 'Add an account later without redeploying']}
                />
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

/** Short points, each with a check; inside the radio's label, so spans, not a list. */
function Points({ items }: { items: string[] }) {
  return (
    <span className="w-modal-c-points">
      {items.map((item) => (
        <span key={item}>
          <BiCheck aria-hidden size={16} />
          {item}
        </span>
      ))}
    </span>
  );
}
