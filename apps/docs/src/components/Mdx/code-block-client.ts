import { trackCopiedCode } from '@/utils/analytics';

/** As long as the Console's copy icon shows its check mark (`@stacktape/ui-react` `COPY_FEEDBACK_MS`). */
const COPY_FEEDBACK_MS = 1500;
type CopyState = 'idle' | 'copied' | 'failed';

// A code example's tabs are the shared tabs, drawn static (DocsCodeBlock). Selecting one shows its panel; the panels
// share one grid cell, so the next paragraph never moves.
const showTab = (group: HTMLElement, tab: HTMLElement) => {
  const tabs = [...group.querySelectorAll<HTMLElement>('.stp-code-tabs [role="tab"]')];
  tabs.forEach((each) => {
    const active = each === tab;
    each.setAttribute('aria-selected', String(active));
    each.tabIndex = active ? 0 : -1;
    each.classList.toggle('stp-ui-tab--active', active);
  });
  group.querySelectorAll('.stacktape-code-block').forEach((panel, index) => {
    panel.setAttribute('aria-hidden', String(index !== tabs.indexOf(tab)));
  });
};

/** The language of the config examples, kept for every page. DocsLayout reads the same key before the page is drawn. */
const CONFIG_LANGUAGE_KEY = 'stacktape-docs-config-language';

const showConfigLanguage = (language: string) => {
  document.documentElement.dataset.configLanguage = language;
  document.querySelectorAll<HTMLElement>('.docs-code[data-config-languages]').forEach((group) => {
    const tabs = group.querySelectorAll<HTMLElement>('.stp-code-tabs [role="tab"]');
    showTab(group, tabs[language === 'yaml' ? 1 : 0]);
  });
};

const selectTab = (group: HTMLElement, tab: HTMLElement) => {
  if (!group.matches('[data-config-languages]')) return showTab(group, tab);
  const language = tab.matches(':first-child') ? 'typescript' : 'yaml';
  // Examples above this one change height too: keep the tab under the pointer.
  const before = tab.getBoundingClientRect().top;
  showConfigLanguage(language);
  window.scrollBy({ top: tab.getBoundingClientRect().top - before, behavior: 'instant' });
  try {
    localStorage.setItem(CONFIG_LANGUAGE_KEY, language);
  } catch {
    // Storage is blocked: the choice lasts for this page.
  }
};

/** The shared copy icon's state: the copy glyph, or the check mark or cross it turns into. */
const showCopyState = (button: HTMLElement, state: CopyState) => {
  const icon = button.querySelector<HTMLElement>('.stp-ui-copy-icon');
  if (!icon) return;
  icon.dataset.copyState = state;
  icon.querySelectorAll('.stp-ui-copy-icon__glyph').forEach((glyph, index) => {
    glyph.toggleAttribute('data-shown', ['idle', 'copied', 'failed'][index] === state);
  });
  const announcement = button.parentElement?.querySelector('output');
  if (announcement) announcement.textContent = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : '';
};

const copyTimers = new WeakMap<HTMLElement, number>();

const copy = async (group: HTMLElement, button: HTMLElement) => {
  const panel = group.matches('[data-code]')
    ? group
    : group.querySelector<HTMLElement>('.stacktape-code-block[aria-hidden="false"]');
  const code = panel?.dataset.code;
  if (!code) return;
  // The async clipboard first; where a browser refuses it, a selected field and `copy`, as the shared copy button does.
  const copied = await navigator.clipboard?.writeText(code).then(
    () => true,
    () => false
  );
  let state: CopyState = 'copied';
  if (!copied) {
    const field = document.createElement('textarea');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    field.value = code;
    document.body.append(field);
    field.select();
    try {
      if (!document.execCommand('copy')) state = 'failed';
    } catch {
      state = 'failed';
    } finally {
      field.remove();
      button.focus({ preventScroll: true });
    }
  }
  if (state === 'copied') trackCopiedCode(code, panel);
  showCopyState(button, state);
  window.clearTimeout(copyTimers.get(button));
  copyTimers.set(
    button,
    window.setTimeout(() => showCopyState(button, 'idle'), COPY_FEEDBACK_MS)
  );
};

const positionPopup = (popup: HTMLElement, anchor: HTMLElement) => {
  const rect = anchor.getBoundingClientRect();
  const margin = 10;
  const gap = 5;
  const below = window.innerHeight - rect.bottom - margin - gap;
  const above = rect.top - margin - gap;
  popup.style.maxHeight = '';
  const flip = popup.offsetHeight > below && above > below;
  popup.style.maxHeight = `${Math.min(360, flip ? above : below)}px`;
  // Leave the next property under the pointer reachable when there is room beside it.
  const rightLimit = document.documentElement.clientWidth - popup.offsetWidth - margin;
  const left = rect.right + gap <= rightLimit ? rect.right + gap : Math.min(rect.left, rightLimit);
  popup.style.left = `${Math.max(margin, left)}px`;
  popup.style.top = `${flip ? rect.top - gap - popup.offsetHeight : rect.bottom + gap}px`;
};

const getToken = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>('.stacktape-code-block [data-hover]') : null;

// One set of delegated listeners also handles examples inserted by the API reference and Astro navigation.
export function setupCodeBlocks() {
  const showSavedLanguage = () => {
    if (document.documentElement.dataset.configLanguage === 'yaml') showConfigLanguage('yaml');
  };
  showSavedLanguage();
  document.addEventListener('astro:after-swap', showSavedLanguage);
  const popup = document.createElement('div');
  popup.className = 'twoslash-popup-container stp-pretty-scrollbar';
  popup.id = 'code-hover';
  popup.setAttribute('role', 'tooltip');
  let anchor: HTMLElement | undefined;
  let hideTimer: number | undefined;

  const hide = () => {
    window.clearTimeout(hideTimer);
    anchor?.removeAttribute('aria-describedby');
    anchor = undefined;
    popup.remove();
  };

  const show = (token: HTMLElement) => {
    window.clearTimeout(hideTimer);
    if (token === anchor) return;
    const panel = token.closest('.stacktape-code-block');
    const template = panel?.querySelectorAll('template')[Number(token.dataset.hover)];
    if (!template) return;
    anchor?.removeAttribute('aria-describedby');
    anchor = token;
    popup.replaceChildren(template.content.cloneNode(true));
    if (!popup.isConnected) document.body.append(popup);
    popup.scrollTop = 0;
    positionPopup(popup, token);
    token.setAttribute('aria-describedby', popup.id);
  };

  document.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch') return;
    if (popup.contains(event.target as Node)) window.clearTimeout(hideTimer);
    const token = getToken(event.target);
    if (token) show(token);
  });
  document.addEventListener('pointerout', (event) => {
    if (!anchor || event.pointerType === 'touch') return;
    const next = event.relatedTarget as Node | null;
    if (anchor.contains(next) || popup.contains(next)) return;
    if (getToken(event.target) === anchor || popup.contains(event.target as Node)) {
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(hide, 130);
    }
  });

  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || popup.contains(event.target)) return;
    const token = getToken(event.target);
    if (token) {
      if (token === anchor && event.pointerType === 'touch') hide();
      else show(token);
      return;
    }
    hide();
    // A command with tabs is a component of its own; only static examples are handled here.
    const group = event.target.closest<HTMLElement>('.docs-code:not(.docs-command), .docs-command[data-static-copy]');
    if (!group) return;
    const tab = event.target.closest<HTMLElement>('.stp-code-tabs [role="tab"]');
    if (tab) selectTab(group, tab);
    const button = event.target.closest<HTMLElement>('.copy-button, .stp-ui-command-line__copy');
    if (button) void copy(group, button);
  });

  document.addEventListener('focusin', (event) => {
    const token = getToken(event.target);
    if (token?.matches(':focus-visible')) {
      // The page scrolls smoothly by default. Position the tip after keyboard focus reaches its target.
      token.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      show(token);
    } else if (!token && !popup.contains(event.target as Node)) hide();
  });
  document.addEventListener('keydown', (event) => {
    // The shared tabs' keys: the arrows, Home and End move to a tab and select it.
    const tab =
      event.target instanceof Element ? event.target.closest<HTMLElement>('.stp-code-tabs [role="tab"]') : null;
    if (tab && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      const group = tab.closest<HTMLElement>('.docs-code')!;
      const tabs = [...group.querySelectorAll<HTMLElement>('.stp-code-tabs [role="tab"]')];
      const at = tabs.indexOf(tab);
      const next =
        event.key === 'Home'
          ? tabs[0]
          : event.key === 'End'
            ? tabs.at(-1)!
            : tabs[(at + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
      event.preventDefault();
      next.focus();
      selectTab(group, next);
      return;
    }
    if (event.key === 'Escape' && anchor) {
      if (popup.contains(document.activeElement)) anchor.focus({ preventScroll: true });
      hide();
      return;
    }
    const token = getToken(event.target);
    if (!token || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      show(token);
      if (event.key === 'Enter') popup.querySelector('a')?.focus();
      return;
    }
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      if (anchor === token && popup.scrollHeight > popup.clientHeight) {
        event.preventDefault();
        popup.scrollBy(0, (event.key === 'PageUp' ? -1 : 1) * (popup.clientHeight - 24));
      }
      return;
    }
    // One Tab stop per example. Move between documented tokens in source order.
    const delta =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (!delta) return;
    const tokens = [...token.closest('pre')!.querySelectorAll<HTMLElement>('[data-hover]')];
    const next = tokens[tokens.indexOf(token) + delta];
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
  window.addEventListener(
    'scroll',
    (event) => {
      if (!anchor || popup.contains(event.target as Node)) return;
      if (!anchor.matches(':focus-visible')) return hide();
      const rect = anchor.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) hide();
      else positionPopup(popup, anchor);
    },
    { capture: true, passive: true }
  );
  window.addEventListener('resize', hide);
  document.addEventListener('astro:before-swap', hide);
}
