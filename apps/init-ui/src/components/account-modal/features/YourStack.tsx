import type { StacktapeConfig } from '@stacktape/config';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Diagram } from '../../lazy-diagram';
import { sceneOf, type FeaturesProps } from './scene';
import { PREVIEW, STACK } from './words';

/** Where a pinned label points: a resource drawn in the diagram, or the pull request's stage in the frame's bar. */
type Pin = { key: 'failing' | 'actions' | 'preview'; label: string; line: string; target: string };
type Point = { x: number; y: number };

/**
 * 4. This project's own stack, drawn by the diagram Review shows, framed as the Console shows a stage after the deploy:
 * its stages in the bar (this one, and a pull request's preview), one resource failing in the Console's red, and
 * three labels pinned to what they are about.
 */
export function YourStack(props: FeaturesProps) {
  const scene = sceneOf(props);
  const previewStage = `pr-${PREVIEW.pullRequest}`;
  const pins: Pin[] = [
    { key: 'failing', ...STACK.failing, target: scene.app.name },
    { key: 'actions', ...STACK.actions, target: scene.operated.name },
    { key: 'preview', ...STACK.preview, target: previewStage }
  ];
  // One object per set of resources: a new one is a new picture.
  const resourcesKey = JSON.stringify(scene.resources);
  const config = useMemo(() => ({ resources: JSON.parse(resourcesKey) }) as unknown as StacktapeConfig, [resourcesKey]);
  const titles = useMemo(
    () => ({ [scene.app.name]: scene.app.title, [scene.operated.name]: scene.operated.title }),
    [scene.app.name, scene.app.title, scene.operated.name, scene.operated.title]
  );
  const statuses = useMemo(
    () => ({ [scene.app.name]: [{ tone: 'critical' as const, text: STACK.failing.label }] }),
    [scene.app.name]
  );
  const frame = useRef<HTMLDivElement>(null);
  const points = usePinPoints(
    frame,
    pins.map(({ target }) => target)
  );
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
        <div className="w-feat-stack-canvas">
          <Suspense fallback={null}>
            <Diagram
              ariaLabel=""
              config={config}
              focusDimming="soft"
              framePadding={props.density === 'roomy' ? 36 : 20}
              hint=""
              layerChoices={[]}
              layout="shown-layers"
              maxFitScale={1.1}
              minLabelSize={11}
              resourceTitles={titles}
              statuses={statuses}
              style={{ width: '100%', height: '100%' }}
            />
          </Suspense>
        </div>
        {pins.map((pin, index) => {
          const at = points[index];
          if (at === undefined) return null;
          return (
            <span
              className={`w-feat-pin is-${pin.key}${at.x > 0.5 ? ' is-left' : ''}`}
              key={pin.key}
              style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%` }}
            >
              <b>{pin.label}</b>
              {pin.line !== '' && <span>{pin.line}</span>}
            </span>
          );
        })}
      </div>
      <figcaption>{STACK.caption}</figcaption>
    </figure>
  );
}

/**
 * Where each target is in the frame, as shares of its width and height: the middle of a resource's drawn shape, or of
 * an element marked `data-pin`. Followed as the diagram lays itself out and as the frame changes size.
 */
function usePinPoints(frame: React.RefObject<HTMLDivElement | null>, targets: string[]) {
  const [points, setPoints] = useState<Array<Point | undefined>>([]);
  const key = targets.join('|');
  useEffect(() => {
    const root = frame.current;
    if (root === null) return;
    let scheduled = 0;
    const measure = () => {
      scheduled = 0;
      const box = root.getBoundingClientRect();
      if (box.width === 0) return;
      const next = key.split('|').map((target) => {
        const element =
          root.querySelector(`[data-pin="${CSS.escape(target)}"]`) ??
          root.querySelector(`g[data-iso-id="${CSS.escape(target)}"]`);
        if (element === null) return undefined;
        const at = element.getBoundingClientRect();
        return {
          x: Math.round(((at.left + at.width / 2 - box.left) / box.width) * 1000) / 1000,
          y: Math.round(((at.top + at.height / 2 - box.top) / box.height) * 1000) / 1000
        };
      });
      setPoints((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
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
  return points;
}
