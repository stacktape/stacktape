import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from 'react';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

export type TabValue = string | number;

export type Tab<Value extends TabValue = TabValue> = {
  value: Value;
  label: ReactNode;
  compactLabel?: ReactNode;
  icon?: ReactNode;
  suffix?: ReactNode;
  disabled?: boolean;
  title?: string;
  panelId?: string;
  /** The address this tab opens. It makes the tab a real link, so it can open in a new tab; a plain click still selects. */
  href?: string;
  /**
   * Tabs of two kinds in one row ("npm pnpm bun" and "macOS Linux Windows") name their kind here: a divider separates
   * the groups and a small muted label leads each one that names itself, so the row does not read as six of one kind.
   * An empty name groups without a label, for the kind that needs none.
   */
  group?: string;
};

export type TabsProps<Value extends TabValue> = {
  tabs: readonly Tab<Value>[];
  value: Value;
  onValueChange?: (value: NoInfer<Value>) => void;
  ariaLabel: string;
  id?: string;
  className?: string;
  style?: CSSProperties;
  appearance?: 'editor' | 'segmented' | 'underline';
  orientation?: 'horizontal' | 'vertical';
  width?: 'fill' | 'fit';
  size?: 'small' | 'medium';
  disabled?: boolean;
  /**
   * `automatic` (the default) selects a tab as the arrow keys reach it, for small switches whose views are already
   * there. `manual`: the arrows only move focus, and Enter or Space selects, for tabs that open a view that loads (a
   * resource's or a stage's tabs), so arrowing to the fourth tab does not load the three on the way (WAI-ARIA tabs).
   */
  activation?: 'automatic' | 'manual';
};

const classes = (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(' ');

type IndicatorGeometry = {
  height: number;
  left: number;
  ready: boolean;
  /**
   * Whether the indicator glides to this place: only to another item. Its first place, and a new size of the same
   * item (a count or a web font arriving after the first render), are taken at once, so a page opens without motion.
   */
  moves: boolean;
  /** The item it was placed for. */
  placedFor: TabValue | null | undefined;
  top: number;
  width: number;
};

const hiddenIndicator: IndicatorGeometry = {
  height: 0,
  left: 0,
  ready: false,
  moves: false,
  placedFor: undefined,
  top: 0,
  width: 0
};

/**
 * The selected surface that slides to the active item: the one Tabs draws, for navigation lists that are not tabs
 * (a project's stage list). Place it inside `container`, which must be positioned, after the items: their refs are
 * attached by the time it measures. It measures `getTarget()` against
 * the container (including its scroll offset) whenever `activeKey` changes or either element resizes, and animates
 * with the tab bar's timing and easing when `activeKey` changes.
 */
export function SlidingIndicator({
  containerRef,
  getTarget,
  activeKey,
  className,
  style
}: {
  containerRef: RefObject<HTMLElement | null>;
  getTarget: () => HTMLElement | null | undefined;
  /** Changes when another item becomes active. */
  activeKey: TabValue | null | undefined;
  className?: string;
  style?: CSSProperties;
}) {
  const [indicator, setIndicator] = useState<IndicatorGeometry>(hiddenIndicator);
  const getTargetRef = useRef(getTarget);
  getTargetRef.current = getTarget;

  const update = useCallback(() => {
    const container = containerRef.current;
    const target = activeKey === null || activeKey === undefined ? null : getTargetRef.current();
    if (!container || !target) {
      setIndicator((current) => (current.ready ? hiddenIndicator : current));
      return;
    }
    const containerBox = container.getBoundingClientRect();
    const targetBox = target.getBoundingClientRect();
    const next = {
      height: targetBox.height,
      left: targetBox.left - containerBox.left - container.clientLeft + container.scrollLeft,
      top: targetBox.top - containerBox.top - container.clientTop + container.scrollTop,
      width: targetBox.width
    };
    setIndicator((current) =>
      current.ready &&
      current.height === next.height &&
      current.left === next.left &&
      current.top === next.top &&
      current.width === next.width
        ? current
        : { ...next, ready: true, moves: current.ready && current.placedFor !== activeKey, placedFor: activeKey }
    );
  }, [activeKey, containerRef]);

  // After every render: items above the target can move it (a list re-sorted) without resizing anything observed.
  useLayoutEffect(() => {
    update();
  });

  useEffect(() => {
    window.addEventListener('resize', update);
    const container = containerRef.current;
    const target = getTargetRef.current();
    if (!container || !target || typeof ResizeObserver === 'undefined') {
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(target);
    return () => {
      window.removeEventListener('resize', update);
      observer.disconnect();
    };
  }, [containerRef, update]);

  return (
    <span
      aria-hidden="true"
      className={classes('stp-ui-tabs__indicator', className)}
      style={{
        ...style,
        height: indicator.height,
        width: indicator.width,
        opacity: indicator.ready ? 1 : 0,
        transform: `translate(${indicator.left}px, ${indicator.top}px)`,
        ...(!indicator.moves && { transition: 'none' })
      }}
    />
  );
}

/**
 * Controlled, accessible navigation between sibling views.
 *
 * This component owns tab semantics, focus movement and the common Stacktape appearance. The host
 * owns the selected value and the panels themselves, which keeps Tabs useful in a page, a form, or
 * the configuration editor without teaching it any of those products.
 */
export function Tabs<const Value extends TabValue>({
  tabs,
  value,
  onValueChange,
  ariaLabel,
  id,
  className,
  style,
  appearance = 'segmented',
  orientation = 'horizontal',
  width = 'fill',
  size = 'medium',
  disabled = false,
  activation = 'automatic'
}: TabsProps<Value>) {
  const generatedId = useId();
  const tabsId = id ?? `stacktape-tabs-${generatedId}`;
  const buttonRefs = useRef<Array<HTMLElement | null>>([]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeIndex = tabs.findIndex((tab) => tab.value === value);
  const hasSlidingIndicator = appearance !== 'underline' && activeIndex >= 0;
  // With manual activation, the tab the arrows reached (until focus leaves the list) is the list's one Tab stop.
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const tabStopIndex =
    focusedIndex !== null && focusedIndex < tabs.length ? focusedIndex : activeIndex >= 0 ? activeIndex : 0;

  useLayoutEffect(() => {
    buttonRefs.current.length = tabs.length;
  }, [tabs.length]);

  // A row of tabs wider than its room scrolls inside itself (a host's CSS makes it, as the phone does). Each end with
  // more tabs past it fades (`data-more-before`, `data-more-after`), and the selected tab is scrolled into view, on the
  // first paint too: a list opened on its fifth status must not hide what it shows.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || orientation !== 'horizontal') return;
    const mark = () => {
      const scrolls = /auto|scroll/.test(getComputedStyle(list).overflowX);
      const room = scrolls ? list.scrollWidth - list.clientWidth : 0;
      list.toggleAttribute('data-more-before', room > 1 && list.scrollLeft > 1);
      list.toggleAttribute('data-more-after', room > 1 && list.scrollLeft < room - 1);
    };
    mark();
    list.addEventListener('scroll', mark, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(mark);
    observer?.observe(list);
    return () => {
      list.removeEventListener('scroll', mark);
      observer?.disconnect();
    };
  });

  useLayoutEffect(() => {
    const list = listRef.current;
    const active = activeIndex >= 0 ? buttonRefs.current[activeIndex] : null;
    if (!list || !active || orientation !== 'horizontal' || list.scrollWidth <= list.clientWidth) return;
    const listBox = list.getBoundingClientRect();
    const box = active.getBoundingClientRect();
    // Past the fade, so the whole label reads.
    const margin = 32;
    if (box.left < listBox.left + margin) list.scrollLeft -= listBox.left + margin - box.left;
    else if (box.right > listBox.right - margin) list.scrollLeft += box.right - (listBox.right - margin);
  }, [activeIndex, orientation]);

  const moveTo = (index: number, step: 1 | -1) => {
    if (tabs.length === 0) return;

    for (let offset = 0; offset < tabs.length; offset += 1) {
      const candidateIndex = (index + step * offset + tabs.length) % tabs.length;
      const candidate = tabs[candidateIndex];
      if (candidate && !candidate.disabled) {
        buttonRefs.current[candidateIndex]?.focus();
        if (activation === 'manual') setFocusedIndex(candidateIndex);
        else onValueChange?.(candidate.value);
        return;
      }
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>, index: number) => {
    const previousKey = orientation === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
    const nextKey = orientation === 'horizontal' ? 'ArrowRight' : 'ArrowDown';
    const tab = tabs[index];

    // A tab drawn as a link selects with Space too, as a tab button does.
    if (event.key === ' ' && tab?.href) {
      event.preventDefault();
      onValueChange?.(tab.value);
      return;
    }
    if (![previousKey, nextKey, 'Home', 'End'].includes(event.key)) return;

    event.preventDefault();
    if (event.key === 'Home') {
      moveTo(0, 1);
    } else if (event.key === 'End') {
      moveTo(tabs.length - 1, -1);
    } else {
      const step = event.key === nextKey ? 1 : -1;
      moveTo(index + step, step);
    }
  };

  if (tabs.length === 0) return null;

  return (
    <div
      className={classes(
        'stp-ui-tabs',
        `stp-ui-tabs--${appearance}`,
        `stp-ui-tabs--${orientation}`,
        `stp-ui-tabs--${width}`,
        `stp-ui-tabs--${size}`,
        disabled && 'stp-ui-tabs--disabled',
        tabs.some((tab) => tab.group !== undefined) && 'stp-ui-tabs--grouped',
        className
      )}
      style={style}
    >
      <div
        aria-label={ariaLabel}
        aria-orientation={orientation}
        className="stp-ui-tabs__list"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusedIndex(null);
        }}
        ref={listRef}
        role="tablist"
      >
        {tabs.map((tab, index) => {
          const isActive = tab.value === value;
          const tabId = `${tabsId}-tab-${String(tab.value)}`;

          const isDisabled = disabled || tab.disabled;
          const shared = {
            'aria-controls': tab.panelId,
            'aria-selected': isActive,
            className: classes('stp-ui-tab', isActive && 'stp-ui-tab--active'),
            id: tabId,
            onKeyDown: (event: KeyboardEvent<HTMLElement>) => handleKeyDown(event, index),
            ref: (element: HTMLElement | null) => {
              buttonRefs.current[index] = element;
            },
            role: 'tab',
            tabIndex: index === tabStopIndex ? 0 : -1,
            title: tab.title
          };
          const content = (
            <>
              {tab.icon && (
                <span aria-hidden="true" className="stp-ui-tab__icon">
                  {tab.icon}
                </span>
              )}
              <span className={classes('stp-ui-tab__label', Boolean(tab.compactLabel) && 'stp-ui-tab__label--full')}>
                {tab.label}
              </span>
              {tab.compactLabel && (
                <span className="stp-ui-tab__label stp-ui-tab__label--compact">{tab.compactLabel}</span>
              )}
              {tab.suffix}
            </>
          );

          const startsGroup = tab.group !== undefined && index > 0 && tab.group !== tabs[index - 1]?.group;
          const groupStart = (startsGroup || (index === 0 && tab.group)) && (
            <Fragment key={`group-${tab.group}`}>
              {startsGroup && <span aria-hidden="true" className="stp-ui-tabs__divider" />}
              {tab.group && (
                <span aria-hidden="true" className="stp-ui-tabs__group">
                  {tab.group}
                </span>
              )}
            </Fragment>
          );

          const control =
            tab.href && !isDisabled ? (
              <a
                {...shared}
                key={tab.value}
                href={tab.href}
                draggable={false}
                onClick={(event) => {
                  // A modified click belongs to the browser: Ctrl or middle click opens a new tab.
                  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
                  event.preventDefault();
                  onValueChange?.(tab.value);
                }}
              >
                {content}
              </a>
            ) : (
              <button
                {...shared}
                key={tab.value}
                disabled={isDisabled}
                onClick={() => onValueChange?.(tab.value)}
                type="button"
              >
                {content}
              </button>
            );
          return groupStart ? [groupStart, control] : control;
        })}
        {hasSlidingIndicator ? (
          <SlidingIndicator
            activeKey={value}
            containerRef={listRef}
            getTarget={() => buttonRefs.current[activeIndex]}
          />
        ) : null}
      </div>
    </div>
  );
}
