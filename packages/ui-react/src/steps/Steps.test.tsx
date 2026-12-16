import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Step, StepMark, Steps } from './Steps.js';

test('a step of instructions leaves its number to the stylesheet and claims no state', () => {
  const markup = renderToStaticMarkup(
    <Steps>
      <Step title="Connect your account">Open the Console.</Step>
    </Steps>
  );

  expect(markup).toBe(
    '<ol class="stp-ui-steps"><li class="stp-ui-step">' +
      '<span aria-hidden="true" class="stp-ui-step-mark"></span>' +
      '<p class="stp-ui-step__title">Connect your account</p>' +
      '<div class="stp-ui-step__body">Open the Console.</div></li></ol>'
  );
});

test('a step that runs says its state in words, beside the decorative mark', () => {
  const markup = renderToStaticMarkup(<Step state="failed" title="Upload" />);

  expect(markup).toContain('data-state="failed"');
  expect(markup).toContain('(Failed)');
  expect(markup).not.toContain('stp-ui-step__body');
});

test('a host can give a step its own head', () => {
  const markup = renderToStaticMarkup(<Step head={<button type="button">Build</button>} state="done" title="unused" />);

  expect(markup).toContain('<button type="button">Build</button>');
  expect(markup).not.toContain('stp-ui-step__title');
});

test('a mark outside a list carries its own number', () => {
  expect(renderToStaticMarkup(<StepMark number={2} />)).toContain('>2</span>');
});
