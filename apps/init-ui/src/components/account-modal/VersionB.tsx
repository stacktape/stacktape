import { ResourceIcon } from '@stacktape/ui-react/resource-icon';
import icon from '../../assets/logo-icon.svg';
import { resourcesOf } from '../../config-resources';
import { resourceOrder } from '../../part-names';
import type { WizardState } from '../../session';
import { resourceTitle } from '../../steps/review-model';
import { storiesOf } from '../../workspace/resource-story';
import {
  ActionSlot,
  FINE_PRINT,
  ModalFrame,
  SkipLink,
  StepButtons,
  useModalParts,
  type AccountModalProps
} from './shared';
import './version-b.css';

const TABS = ['Logs', 'Metrics', 'Costs', 'Deploy history'];
/** The tab the picture shows open. */
const OPEN_TAB = 'Metrics';
const MAX_ROWS = 4;

/** B. One ask beside a small drawing of the Console with this project's stack in it. */
export function VersionB(props: AccountModalProps) {
  const parts = useModalParts(props);
  return (
    <ModalFrame props={props} title={parts.askTitle} version="b">
      <ConsolePicture region={props.region} stage={props.stage} state={props.state} />
      <div className="w-modal-b-main">
        {parts.isAtForm && (
          <div className="w-modal-b-intro">
            <p className="w-modal-lead">
              See your stacks in the Console, deploy from Git pushes, and get email help if a deploy fails.
            </p>
            <p className="w-modal-fine">{FINE_PRINT}</p>
          </div>
        )}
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

/** A smooth line of `count` points between 0 and 1, the same for the same name every time. */
const wave = (name: string, count: number): number[] => {
  const seed = [...name].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 997, 7);
  return Array.from({ length: count }, (_, index) => {
    const x = index / (count - 1);
    return (
      0.5 +
      0.2 * Math.sin(x * 5.2 + seed) +
      0.12 * Math.sin(x * 11.5 + seed * 1.7) +
      0.05 * Math.sin(x * 23 + seed * 2.3)
    );
  });
};

const pathOf = (values: number[], width: number, height: number) =>
  values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * width;
      const y = height - value * height;
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');

/**
 * The Console as it would show this stage: its name, its tabs, a chart and the stack's resources. Drawn here, in the
 * Console's look; the words a screen reader needs are in the caption.
 */
function ConsolePicture({ state, stage, region }: { state: WizardState; stage: string; region: string }) {
  const resources = resourcesOf(state);
  const stories = storiesOf(state, resources);
  const rows = resourceOrder(resources).slice(0, MAX_ROWS);
  const traffic = wave(`${state.projectName}-${stage}`, 80);
  return (
    <figure className="w-console-pic">
      <div aria-hidden className="w-console-pic-window">
        <div className="w-console-pic-bar">
          <img alt="" className="w-console-pic-logo" src={icon} />
          <span className="w-console-pic-name">{state.projectName}</span>
          <span className="w-console-pic-sep">/</span>
          <span className="w-console-pic-stage">{stage || 'dev'}</span>
          <span className="w-console-pic-region">{region}</span>
        </div>
        <div className="w-console-pic-tabs">
          {TABS.map((tab) => (
            <span className={tab === OPEN_TAB ? 'is-open' : undefined} key={tab}>
              {tab}
            </span>
          ))}
        </div>
        <div className="w-console-pic-chart">
          <svg preserveAspectRatio="none" viewBox="0 0 240 100">
            <path className="is-fill" d={`${pathOf(traffic, 240, 92)} L240 100 L0 100 Z`} />
            <path className="is-line" d={pathOf(traffic, 240, 92)} />
          </svg>
        </div>
        <ul className="w-console-pic-rows">
          {rows.map(([name, resource]) => (
            <li key={name}>
              <ResourceIcon resourceType={resource.type} size={16} />
              <span className="w-console-pic-row-name">{stories[name]?.plainName ?? resourceTitle(resource)}</span>
              <svg className="w-console-pic-spark" preserveAspectRatio="none" viewBox="0 0 48 14">
                <path d={pathOf(wave(name, 24), 48, 12)} />
              </svg>
            </li>
          ))}
        </ul>
      </div>
      <figcaption>Stacktape Console: every stack in your AWS account.</figcaption>
    </figure>
  );
}
