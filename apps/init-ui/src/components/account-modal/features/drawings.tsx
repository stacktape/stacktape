import { ResourceIcon } from '@stacktape/ui-react/resource-icon';
import type { ReactNode } from 'react';
import icon from '../../../assets/logo-icon.svg';
import type { Scene } from './scene';
import { INCIDENT, PREVIEW, RESOURCE, type Drawing } from './words';
import './drawings.css';

/**
 * Crops of the Console (and of a pull request on GitHub) drawn with HTML in the Console's look: its surfaces, borders,
 * type, status colours and buttons, with the person's own project in them. `small` fits a tile of the three pictures;
 * `large` fills the drawn Console window. They are decoration for a screen reader: the labels beside them say it.
 */
type DrawingProps = { scene: Scene; size: 'small' | 'large' };

/** An incident of this project's app: what broke, that it still fails, the error from its logs, and what to do. */
export function IncidentDrawing({ scene, size }: DrawingProps) {
  return (
    <Sheet className="is-incident" size={size}>
      <p className="w-pic-head">
        <b className="w-pic-title">{INCIDENT.title}</b>
        <span className="w-pic-bad">{INCIDENT.severity}</span>
      </p>
      <p className="w-pic-where">
        {scene.project} / {scene.stage} · {scene.app.title}
      </p>
      <p className="w-pic-status">
        <i className="w-pic-dot is-bad" />
        <b className="w-pic-bad">{INCIDENT.status}</b>
        <span>{INCIDENT.statusLine}</span>
      </p>
      <code className="w-pic-code">{INCIDENT.error}</code>
      <Buttons primary={INCIDENT.primary} rest={[INCIDENT.secondary]} />
    </Sheet>
  );
}

/** Stacktape's comment on a pull request: its preview's address and what the preview is estimated to cost. */
export function PreviewDrawing({ scene, size }: DrawingProps) {
  return (
    <Sheet className="is-comment" size={size}>
      <p className="w-pic-comment-head">
        <img alt="" className="w-pic-avatar" src={icon} />
        <b>{PREVIEW.author}</b>
        <span className="w-pic-bot">bot</span>
        <span>{PREVIEW.commented}</span>
      </p>
      <div className="w-pic-comment-body">
        <b className="w-pic-title">{PREVIEW.heading}</b>
        <span className="w-pic-link">{PREVIEW.addressOf(scene)}</span>
        <span className="w-pic-cost">{PREVIEW.cost}</span>
      </div>
    </Sheet>
  );
}

/** The page of one of the project's resources, with the actions it is built for. */
export function ResourceDrawing({ scene, size }: DrawingProps) {
  const { operated } = scene;
  return (
    <Sheet className="is-resource" size={size}>
      <p className="w-pic-head">
        <ResourceIcon resourceType={operated.type} size={size === 'large' ? 18 : 16} />
        <b className="w-pic-title">{operated.title}</b>
        <span className="w-pic-good">
          <i className="w-pic-dot is-good" />
          {RESOURCE.state}
        </span>
      </p>
      <p className="w-pic-where">
        {scene.project} / {scene.stage} · <span className="w-pic-mono">{operated.name}</span>
      </p>
      <Buttons rest={RESOURCE.actions} />
    </Sheet>
  );
}

const DRAWINGS: Readonly<Record<Drawing, (props: DrawingProps) => ReactNode>> = {
  incident: IncidentDrawing,
  preview: PreviewDrawing,
  resource: ResourceDrawing
};

/** One of the three drawings by name. */
export function DrawingOf({ drawing, ...props }: DrawingProps & { drawing: Drawing }) {
  const Picture = DRAWINGS[drawing];
  return <Picture {...props} />;
}

function Sheet({ className, size, children }: { className: string; size: DrawingProps['size']; children: ReactNode }) {
  return (
    <div aria-hidden className={`w-pic ${className} is-${size}`}>
      {children}
    </div>
  );
}

/** Buttons as the Console draws them: the one that matters in its teal, the others plain. */
function Buttons({ primary, rest }: { primary?: string; rest: readonly string[] }) {
  return (
    <p className="w-pic-buttons">
      {primary !== undefined && <span className="is-primary">{primary}</span>}
      {rest.map((name) => (
        <span key={name}>{name}</span>
      ))}
    </p>
  );
}
