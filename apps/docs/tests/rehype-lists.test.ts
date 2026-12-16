import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AstNode } from '../src/utils/ast.ts';
import { rehypeLists } from '../src/utils/rehype-lists.ts';

const text = (value: string): AstNode => ({ type: 'text', value });
const el = (tagName: string, ...children: AstNode[]): AstNode => ({
  type: 'element',
  tagName,
  properties: {},
  children
});
const lead = (name: string, rest: string) => el('li', el('strong', text(name)), text(rest));

/** The tree as tags and text, which is all these tests compare. */
const print = (node: AstNode): string => {
  if (node.type === 'text') return String(node.value);
  const inner = ((node.children as AstNode[]) ?? []).map(print).join('');
  if (node.type !== 'element') return inner;
  const className = (node.properties as { className?: string[] }).className?.join('.');
  return `<${node.tagName}${className ? `.${className}` : ''}>${inner}</${node.tagName}>`;
};
const draw = (...children: AstNode[]) => {
  const tree = { type: 'root', children };
  rehypeLists()(tree);
  return print(tree);
};

test('bullets that each name something become rows of a name and its description', () => {
  assert.equal(
    draw(el('ul', lead('Format:', ' a zip file.'), text('\n'), lead('Size', ': npm decides.'))),
    '<ul.docs-terms>' +
      '<li><p.docs-terms__name>Format</p><div.docs-terms__body>A zip file.</div></li>' +
      '<li><p.docs-terms__name>Size</p><div.docs-terms__body>npm decides.</div></li></ul>'
  );
});

test('a list stays plain when one item has no name of its own', () => {
  const list = el('ul', lead('Format:', ' a zip file.'), el('li', text('Anything else.')));
  assert.equal(draw(list), '<ul><li><strong>Format:</strong> a zip file.</li><li>Anything else.</li></ul>');
  const sentence = el('ul', lead('Format:', ' a zip file.'), lead('Deploy', ' the stage.'));
  assert.equal(
    draw(sentence),
    '<ul><li><strong>Format:</strong> a zip file.</li><li><strong>Deploy</strong> the stage.</li></ul>'
  );
});

test('a list in a div with a class of its own keeps the layout that class gives it', () => {
  const points = {
    type: 'mdxJsxFlowElement',
    name: 'div',
    attributes: [{ type: 'mdxJsxAttribute', name: 'className', value: 'stp-points' }],
    children: [el('ul', lead('Format:', ' a zip file.'))]
  };
  assert.equal(draw(points), '<ul><li><strong>Format:</strong> a zip file.</li></ul>');
});

test('three or more numbered items with a bold lead become steps, two stay a numbered list', () => {
  const items = [lead('Build:', ' packages the code.'), lead('Deploy', ' the stage.'), lead('Check.', '')];
  const drawn = draw(el('ol', ...items));
  assert.match(drawn, /^<ol\.stp-ui-steps>(<li\.stp-ui-step>.*<\/li>){3}<\/ol>$/);
  assert.match(drawn, /<p\.stp-ui-step__title>Build<\/p><div\.stp-ui-step__body>Packages the code\.<\/div>/);
  assert.match(drawn, /<div\.stp-ui-step__body><strong>Deploy<\/strong> the stage\.<\/div>/);
  assert.match(draw(el('ol', items[0], items[1])), /^<ol><li>/);
});

test('steps written by hand need a title', () => {
  const step = (attributes: AstNode[]) => ({
    type: 'mdxJsxFlowElement',
    name: 'Steps',
    attributes: [],
    children: [{ type: 'mdxJsxFlowElement', name: 'Step', attributes, children: [el('p', text('Open the Console.'))] }]
  });
  assert.equal(
    draw(step([{ type: 'mdxJsxAttribute', name: 'title', value: 'Connect' }])),
    '<ol.stp-ui-steps><li.stp-ui-step><span.stp-ui-step-mark></span><p.stp-ui-step__title>Connect</p>' +
      '<div.stp-ui-step__body><p>Open the Console.</p></div></li></ol>'
  );
  assert.throws(() => draw(step([])), /needs a title/);
});
