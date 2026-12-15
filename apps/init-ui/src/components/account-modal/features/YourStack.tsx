import type { StacktapeConfig } from '@stacktape/config';
import { Suspense, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Diagram } from '../../lazy-diagram';
import { sceneOf, type FeaturesProps } from './scene';
import { EXAMPLE, PREVIEW, STACK } from './words';

type PinKey = 'preview' | 'failing' | 'operated';
/** A label and what it points at: a resource drawn in the diagram, or the pull request's stage in the frame's bar. */
type Pin = { key: PinKey; label: string; line: string; target: string };
/** A line from a label's edge to the middle of what it points at, in the frame's pixels. */
type Point = { x: number; y: number };
type Leader = { key: PinKey; from: Point; to: Point };

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/**
 * The shortest tidy line from a label to what it points at, edge to edge: straight down or across where the two share
 * a band, else from the label's side that faces the target to the target's nearest corner.
 */
const between = (near: DOMRect, far: DOMRect): [Point, Point] => {
  const across = [Math.max(near.left, far.left), Math.min(near.right, far.right)] as const;
  if (across[1] - across[0] > 8) {
    const x = (across[0] + across[1]) / 2;
    return far.bottom <= near.top
      ? [
          { x, y: near.top },
          { x, y: far.bottom }
        ]
      : [
          { x, y: near.bottom },
          { x, y: far.top }
        ];
  }
  const down = [Math.max(near.top, far.top), Math.min(near.bottom, far.bottom)] as const;
  if (down[1] - down[0] > 8) {
    const y = (down[0] + down[1]) / 2;
    return far.right <= near.left
      ? [
          { x: near.left, y },
          { x: far.right, y }
        ]
      : [
          { x: near.right, y },
          { x: far.left, y }
        ];
  }
  const side = far.left >= near.right ? near.right : near.left;
  const from = { x: side, y: clamp(far.top + far.height / 2, near.top + 8, near.bottom - 8) };
  return [from, { x: clamp(from.x, far.left, far.right), y: clamp(from.y, far.top, far.bottom) }];
};

/**
 * 4. This project's own stack, drawn by the diagram Review shows, framed as the Console shows a stage after the deploy:
 * its stages in the bar (this one, and a pull request's preview), the app marked failing in the Console's red, and
 * three labels in the frame's margins, each joined by a thin line to what it is about.
 */
export function YourStack(props: FeaturesProps) {
  const scene = sceneOf(props);
  const previewStage = `pr-${PREVIEW.pullRequest}`;
  const pins: Pin[] = [
    { key: 'preview', ...STACK.preview, target: previewStage },
    { key: 'failing', ...STACK.failing, target: scene.app.name },
    { key: 'operated', ...STACK.operated, target: scene.operated.name }
  ];
  // One object per set of resources: a new one is a new picture.
  const resourcesKey = JSON.stringify(scene.resources);
  const config = useMemo(() => ({ resources: JSON.parse(resourcesKey) }) as unknown as StacktapeConfig, [resourcesKey]);
  const titlesKey = JSON.stringify(scene.list.map(({ name, title }) => [name, title]));
  const titles = useMemo(() => Object.fromEntries(JSON.parse(titlesKey) as Array<[string, string]>), [titlesKey]);
  const statuses = useMemo(
    () => ({ [scene.app.name]: [{ tone: 'critical' as const, text: STACK.incident }] }),
    [scene.app.name]
  );
  const frame = useRef<HTMLDivElement>(null);
  const leaders = useLeaders(frame, pins);
  return (
    <figure className={`w-feat-stack is-${props.density}`}>
      <div aria-hidden className="w-feat-stack-frame" ref={frame}>
        <p className="w-feat-stack-bar">
          <span className="w-feat-stack-stage is-open">
            <i className="w-pic-dot is-bad" />
            {scene.stage}
          </span>
          <span className="w-feat-stack-stage" data-pin={previewStage}>
            <i className="w-pic-dot is-good" />
            {previewStage}
          </span>
          <span className="w-feat-stack-region">{scene.region}</span>
        </p>
        <div className="w-feat-stack-body">
          <div className="w-feat-stack-canvas">
            <Suspense fallback={null}>
              <Diagram
                ariaLabel=""
                config={config}
                framePadding={props.density === 'roomy' ? 24 : 12}
                hint=""
                layerChoices={[]}
                layout="shown-layers"
                maxFitScale={props.density === 'roomy' ? 1.6 : 1.3}
                // The type line under each name is drawn smaller than the name: 14px names keep it at 11px or more.
                minLabelSize={14}
                resourceTitles={titles}
                statuses={statuses}
                style={{ width: '100%', height: '100%' }}
              />
            </Suspense>
          </div>
          {pins.map((pin) => (
            <span className={`w-feat-pin is-${pin.key}`} data-callout={pin.key} key={pin.key}>
              <b>{pin.label}</b>
              {pin.key === 'failing' && <i className="w-pic-example">{EXAMPLE}</i>}
              <span>{pin.line}</span>
            </span>
          ))}
        </div>
        <svg className="w-feat-stack-leaders">
          {leaders.map(({ key, from, to }) => (
            <g className={`is-${key}`} key={key}>
              <line x1={from.x} x2={to.x} y1={from.y} y2={to.y} />
              <circle cx={to.x} cy={to.y} r={3} />
            </g>
          ))}
        </svg>
      </div>
      <figcaption>{STACK.captionOf(scene)}</figcaption>
    </figure>
  );
}

/**
 * Where each label's line runs: from the side of the label that faces its target to the target's middle (a resource
 * drawn in the diagram, or an element marked `data-pin`). Followed as the diagram lays itself out and as the frame
 * changes size.
 */
function useLeaders(frame: RefObject<HTMLDivElement | null>, pins: Pin[]) {
  const [leaders, setLeaders] = useState<Leader[]>([]);
  const key = pins.map((pin) => `${pin.key}:${pin.target}`).join('|');
  useEffect(() => {
    const root = frame.current;
    if (root === null) return;
    let scheduled = 0;
    const measure = () => {
      scheduled = 0;
      const box = root.getBoundingClientRect();
      if (box.width === 0) return;
      // Measured boxes come back scaled (a large window scales the modal up); the lines are drawn inside it, unscaled.
      const zoom = root.offsetWidth > 0 ? box.width / root.offsetWidth : 1;
      const next = key.split('|').flatMap((entry): Leader[] => {
        const [pinKey, target] = entry.split(':') as [PinKey, string];
        const callout = root.querySelector(`[data-callout="${pinKey}"]`);
        const aim =
          root.querySelector(`[data-pin="${CSS.escape(target)}"]`) ??
          root.querySelector(`.stp-diagram__node[data-iso-id="${CSS.escape(target)}"]`);
        if (callout === null || aim === null) return [];
        const near = callout.getBoundingClientRect();
        const far = aim.getBoundingClientRect();
        const [start, to] = between(near, far).map((point) => ({
          x: Math.round((point.x - box.left) / zoom),
          y: Math.round((point.y - box.top) / zoom)
        })) as [Point, Point];
        return [{ key: pinKey, from: start, to }];
      });
      setLeaders((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    const schedule = () => {
      if (scheduled === 0) scheduled = requestAnimationFrame(measure);
    };
    const resized = new ResizeObserver(schedule);
    resized.observe(root);
    const changed = new MutationObserver(schedule);
    changed.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['transform', 'viewBox']
    });
    schedule();
    return () => {
      cancelAnimationFrame(scheduled);
      resized.disconnect();
      changed.disconnect();
    };
  }, [frame, key]);
  return leaders;
}
