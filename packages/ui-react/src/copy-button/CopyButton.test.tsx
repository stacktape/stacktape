import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { CopyButton, CopyIconButton, CopyStateIcon } from './CopyButton.tsx';
import { COPY_ICON_PATH } from './copy-feedback.ts';

test('the icon is one outline, drawn for its state before any script runs', () => {
  const idle = renderToStaticMarkup(<CopyStateIcon state="idle" />);
  expect(idle.match(/<path/g)).toHaveLength(1);
  expect(idle).toContain(`d="${COPY_ICON_PATH.idle}"`);
  expect(idle).toContain('data-copy-state="idle"');

  expect(renderToStaticMarkup(<CopyStateIcon state="copied" />)).toContain(`d="${COPY_ICON_PATH.copied}"`);
});

test('a labelled button reserves the other label, so it keeps its width', () => {
  const markup = renderToStaticMarkup(<CopyButton ariaLabel="Copy the account ID" value="481516234200" />);

  expect(markup).toContain('data-reserved="Copied"');
  expect(markup).toContain('aria-label="Copy the account ID"');
  expect(markup).toContain('<output aria-live="polite"');
});

test('an icon button is named by its label', () => {
  const markup = renderToStaticMarkup(<CopyIconButton label="Copy the command" tooltip={null} value="stacktape" />);

  expect(markup).toContain('aria-label="Copy the command"');
  expect(markup).toContain('stp-ui-button--plain');
});
