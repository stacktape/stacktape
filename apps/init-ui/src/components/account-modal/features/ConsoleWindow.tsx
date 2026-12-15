import { useId, useRef, useState, type KeyboardEvent } from 'react';
import icon from '../../../assets/logo-icon.svg';
import { DrawingOf } from './drawings';
import { sceneOf, type FeaturesProps } from './scene';
import { WINDOW_TABS } from './words';

/**
 * 3. One drawn Console window with this project in its bar and a tab per lead feature. A tab shows that feature's
 * drawing, larger than the three pictures', and the caption under the window says it. Real tabs: arrows, Home and End
 * move between them; nothing advances by itself.
 */
export function ConsoleWindow(props: FeaturesProps) {
  const scene = sceneOf(props);
  const [open, setOpen] = useState(0);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const id = useId();
  const current = WINDOW_TABS[open]!;
  const move = (event: KeyboardEvent) => {
    const last = WINDOW_TABS.length - 1;
    const next =
      event.key === 'ArrowRight'
        ? open === last
          ? 0
          : open + 1
        : event.key === 'ArrowLeft'
          ? open === 0
            ? last
            : open - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    setOpen(next);
    tabs.current[next]?.focus();
  };
  return (
    <figure className={`w-feat-window is-${props.density}`}>
      <div className="w-feat-window-frame">
        <p aria-hidden className="w-feat-window-bar">
          <img alt="" src={icon} />
          <b>{scene.project}</b>
          <span>/</span>
          <b>{scene.stage}</b>
          <span className="w-feat-window-region">{scene.region}</span>
        </p>
        {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- the tabs inside take the focus. */}
        <div aria-label="What an account gives" className="w-feat-window-tabs" onKeyDown={move} role="tablist">
          {WINDOW_TABS.map(({ tab }, index) => (
            <button
              aria-controls={`${id}-panel`}
              aria-selected={index === open}
              id={`${id}-tab-${index}`}
              key={tab}
              onClick={() => setOpen(index)}
              ref={(element) => {
                tabs.current[index] = element;
              }}
              role="tab"
              tabIndex={index === open ? 0 : -1}
              type="button"
            >
              {tab}
            </button>
          ))}
        </div>
        <div
          aria-describedby={`${id}-caption`}
          aria-labelledby={`${id}-tab-${open}`}
          className="w-feat-window-body"
          id={`${id}-panel`}
          role="tabpanel"
        >
          <div className="w-feat-window-picture" key={open}>
            <DrawingOf drawing={current.drawing} scene={scene} size={props.density === 'roomy' ? 'large' : 'small'} />
          </div>
        </div>
      </div>
      <figcaption id={`${id}-caption`}>{current.caption}</figcaption>
    </figure>
  );
}
