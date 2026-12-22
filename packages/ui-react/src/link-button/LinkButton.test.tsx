import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { LinkButton } from './LinkButton.js';

test('a link-style button never submits the form it sits in', () => {
  const markup = renderToStaticMarkup(<LinkButton>Try again</LinkButton>);

  expect(markup).toBe('<button type="button" class="stp-ui-link-button">Try again</button>');
});

test('the muted tone and a placing class add to the shared look', () => {
  const markup = renderToStaticMarkup(
    <LinkButton tone="muted" className="ms-2" disabled>
      Not now
    </LinkButton>
  );

  expect(markup).toContain('class="stp-ui-link-button stp-ui-link-button--muted ms-2"');
  expect(markup).toContain('disabled=""');
});

test('a caller may still ask for a submit button', () => {
  expect(renderToStaticMarkup(<LinkButton type="submit">Send</LinkButton>)).toContain('type="submit"');
});

test('a mark before the words stands outside the line, which only the words carry', () => {
  const markup = renderToStaticMarkup(
    <LinkButton icon={<svg aria-hidden />} tone="muted">
      GitHub
    </LinkButton>
  );

  expect(markup).toBe(
    '<button type="button" class="stp-ui-link-button stp-ui-link-button--muted stp-ui-link-button--with-icon"><svg aria-hidden="true"></svg><span class="stp-ui-link-button__label">GitHub</span></button>'
  );
});
