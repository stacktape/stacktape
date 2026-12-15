import { ResourceIcon } from '@stacktape/ui-react/resource-icon';
import type { ReactNode } from 'react';
import { TbGitPullRequest } from 'react-icons/tb';
import icon from '../../../assets/logo-icon.svg';
import type { Scene, SceneResource } from './scene';
import { COSTS, EXAMPLE, INCIDENT, PREVIEW, RESOURCE, type Drawing } from './words';
import './drawings.css';

/**
 * Crops of the Console (and of a pull request on GitHub) drawn with HTML in the Console's look: its surfaces, borders,
 * type, status colours and buttons, with the person's own project in them. `small` fits a tile of the three pictures
 * and a short window; `large` fills the drawn Console window, whose bar already names the project and the stage. Made-up
 * numbers carry an "Example" tag. They are decoration for a screen reader: the labels beside them say it.
 */
type DrawingProps = { scene: Scene; size: 'small' | 'large' };

/** An incident of this project's app: what broke, that it still fails, the error from its logs, and what to do. */
function IncidentDrawing({ size }: DrawingProps) {
  const isLarge = size === 'large';
  return (
    <Sheet className="is-incident" isExample size={size}>
      <p className="w-pic-head">
        <b className="w-pic-title">{INCIDENT.title}</b>
        {isLarge && <span className="w-pic-bad">{INCIDENT.severity}</span>}
      </p>
      <p className="w-pic-status">
        <i className="w-pic-dot is-bad" />
        <span>
          <b className="w-pic-bad">{INCIDENT.status}</b> · {INCIDENT.statusRest}
        </span>
      </p>
      <code className="w-pic-code">{INCIDENT.error}</code>
      {isLarge && <p className="w-pic-where">{INCIDENT.events}</p>}
      <Buttons primary={INCIDENT.button} />
    </Sheet>
  );
}

/** Stacktape's comment on a pull request: its preview's address, its estimated cost, and that it goes away. */
function PreviewDrawing({ scene, size }: DrawingProps) {
  const isLarge = size === 'large';
  return (
    <Sheet className="is-comment" size={size}>
      <p className="w-pic-comment-head">
        {isLarge ? <TbGitPullRequest className="w-pic-pr" /> : <img alt="" className="w-pic-avatar" src={icon} />}
        <b>{isLarge ? PREVIEW.where : PREVIEW.sender}</b>
        <span>· PR #{PREVIEW.pullRequest}</span>
        <ExampleTag />
      </p>
      <div className="w-pic-comment-body">
        {isLarge && (
          <p className="w-pic-from">
            <img alt="" className="w-pic-avatar" src={icon} />
            <b>{PREVIEW.sender}</b>
          </p>
        )}
        <span>
          {PREVIEW.liveLabel} <span className="w-pic-link">{withBreak(PREVIEW.addressOf(scene))}</span>
        </span>
        <span className="w-pic-cost">{PREVIEW.cost}</span>
        <span>{PREVIEW.deletes}</span>
      </div>
    </Sheet>
  );
}

/** The page of one of the project's resources, with the actions it is built for; large, beside the others. */
function ResourceDrawing({ scene, size }: DrawingProps) {
  const { operated } = scene;
  const actions = <Buttons rest={RESOURCE.actions[operated.kind ?? 'container']} />;
  const health = (
    <p className="w-pic-status">
      <i className="w-pic-dot is-good" />
      <span>
        {RESOURCE.health} · {RESOURCE.state}
      </span>
    </p>
  );
  if (size === 'small') {
    return (
      <Sheet className="is-resource" size={size}>
        <p className="w-pic-head">
          <ResourceIcon resourceType={operated.type} size={16} />
          <span className="w-pic-path">
            {scene.project} / {scene.stage} · <b>{operated.title}</b>
          </span>
        </p>
        {health}
        {actions}
      </Sheet>
    );
  }
  return (
    <Sheet className="is-resource is-split" size={size}>
      <ul className="w-pic-nav">
        {scene.list.slice(0, 4).map((resource) => (
          <li className={resource.name === operated.name ? 'is-open' : undefined} key={resource.name}>
            <ResourceIcon resourceType={resource.type} size={16} />
            {resource.title}
          </li>
        ))}
      </ul>
      <div className="w-pic-page">
        <p className="w-pic-head">
          <ResourceIcon resourceType={operated.type} size={18} />
          <b className="w-pic-title">{operated.title}</b>
        </p>
        {health}
        {actions}
      </div>
    </Sheet>
  );
}

/** What the stage cost this month against its budget, and what each resource took of it. */
function CostsDrawing({ scene, size }: DrawingProps) {
  // The made-up amounts go to the resources most likely to cost the most: where data lives first.
  const rows: SceneResource[] = [
    ...scene.list.filter((resource) => resource.kind === 'database'),
    ...scene.list.filter((resource) => resource.kind !== 'database')
  ].slice(0, COSTS.amounts.length);
  return (
    <Sheet className="is-costs" isExample size={size}>
      <p className="w-pic-head">
        <b className="w-pic-title">{COSTS.page}</b>
      </p>
      <p className="w-pic-total">
        <b>{COSTS.total}</b>
        <span>· {COSTS.budget}</span>
      </p>
      <span className="w-pic-meter">
        <i style={{ width: `${COSTS.share * 100}%` }} />
      </span>
      <ul className="w-pic-rows">
        {rows.map((resource, index) => (
          <li key={resource.name}>
            <ResourceIcon resourceType={resource.type} size={16} />
            <span>{resource.title}</span>
            <b>{COSTS.amounts[index]}</b>
          </li>
        ))}
      </ul>
      <p className="w-pic-where">{COSTS.footnote}</p>
    </Sheet>
  );
}

/** An address that may wrap after its scheme, never inside its name. */
const withBreak = (address: string) => {
  const [scheme, rest] = address.split('//');
  return rest === undefined ? (
    address
  ) : (
    <>
      <span className="w-pic-nowrap">{`${scheme}//`}</span>
      <wbr />
      <span className="w-pic-nowrap">{rest}</span>
    </>
  );
};

const DRAWINGS: Readonly<Record<Drawing, (props: DrawingProps) => ReactNode>> = {
  incident: IncidentDrawing,
  preview: PreviewDrawing,
  resource: ResourceDrawing,
  costs: CostsDrawing
};

/** One of the drawings by name. */
export function DrawingOf({ drawing, ...props }: DrawingProps & { drawing: Drawing }) {
  const Picture = DRAWINGS[drawing];
  return <Picture {...props} />;
}

function Sheet({
  className,
  size,
  isExample = false,
  children
}: {
  className: string;
  size: DrawingProps['size'];
  isExample?: boolean;
  children: ReactNode;
}) {
  return (
    <div aria-hidden className={`w-pic ${className} is-${size}`}>
      {isExample && <ExampleTag />}
      {children}
    </div>
  );
}

const NONE: readonly string[] = [];

function ExampleTag() {
  return <span className="w-pic-example">{EXAMPLE}</span>;
}

/** Buttons as the Console draws them: the one that matters in its teal, the others plain. */
function Buttons({ primary, rest = NONE }: { primary?: string; rest?: readonly string[] }) {
  return (
    <p className="w-pic-buttons">
      {primary !== undefined && <span className="is-primary">{primary}</span>}
      {rest.map((name) => (
        <span key={name}>{name}</span>
      ))}
    </p>
  );
}
