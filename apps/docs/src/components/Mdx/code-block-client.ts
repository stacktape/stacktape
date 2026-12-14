import { detectInstallPlatform, type InstallPlatform } from '@stacktape/ui-react/install-platform';
import { trackCopiedCode } from '@/utils/analytics';

const labels: Record<`${InstallPlatform['os']}-${InstallPlatform['arch']}`, string[]> = {
  'macos-arm64': ['macOS (Apple silicon)', 'macOS'],
  'macos-x64': ['macOS (Intel)', 'macOS'],
  'linux-x64': ['Linux (x64)', 'Linux'],
  'linux-arm64': ['Linux (ARM64)', 'Linux'],
  'windows-x64': ['Windows (x64)', 'Windows (PowerShell)', 'Windows'],
  'windows-arm64': ['Windows (ARM64)', 'Windows (PowerShell)', 'Windows']
};

const selectTab = (group: HTMLElement, tab: HTMLElement) => {
  group.querySelectorAll('[data-code-tab]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button === tab));
    button.classList.toggle('is-active', button === tab);
  });
  group.querySelectorAll('.stacktape-code-block').forEach((panel, index) => {
    panel.setAttribute('aria-hidden', String(index !== Number(tab.dataset.codeTab)));
  });
};

const osLabels = new Set(Object.values(labels).flat());

// Only a group of installers alone follows the reader's system. A group that also offers npm, pnpm, bun or uv keeps its
// first tab, as on stacktape.com: `npx stacktape init` is the way in, and the page never swaps a command after load.
const selectInstallTabs = async () => {
  const groups = [...document.querySelectorAll<HTMLElement>('.docs-code:has([data-code-tab])')].filter((group) =>
    [...group.querySelectorAll('[data-code-tab]')].every((tab) => osLabels.has(tab.textContent ?? ''))
  );
  if (!groups.length) return;
  const platform = await detectInstallPlatform();
  if (!platform) return;
  for (const group of groups) {
    if (group.dataset.chosen) continue;
    const tabs = [...group.querySelectorAll<HTMLElement>('[data-code-tab]')];
    const tab = labels[`${platform.os}-${platform.arch}`]
      .map((label) => tabs.find((el) => el.textContent === label))
      .find(Boolean);
    if (tab) selectTab(group, tab);
  }
};

const copy = async (group: HTMLElement, button: HTMLElement) => {
  const panel = group.querySelector<HTMLElement>('.stacktape-code-block[aria-hidden="false"]');
  const code = panel?.dataset.code;
  if (!code) return;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(code);
    else {
      const field = document.createElement('textarea');
      field.style.position = 'fixed';
      field.value = code;
      document.body.append(field);
      field.select();
      try {
        if (!document.execCommand('copy')) throw new Error('Copy failed');
      } finally {
        field.remove();
        button.focus({ preventScroll: true });
      }
    }
    button.setAttribute('aria-label', 'Code copied');
    trackCopiedCode(code, panel);
  } catch {
    button.setAttribute('aria-label', 'Copy failed');
  }
  window.setTimeout(() => button.setAttribute('aria-label', 'Copy code'), 1500);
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
    const group = event.target.closest<HTMLElement>('.docs-code');
    if (!group) return;
    const tab = event.target.closest<HTMLElement>('[data-code-tab]');
    if (tab) {
      group.dataset.chosen = 'true';
      selectTab(group, tab);
    }
    const button = event.target.closest<HTMLElement>('.copy-button');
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
  document.addEventListener('astro:page-load', selectInstallTabs);
}
