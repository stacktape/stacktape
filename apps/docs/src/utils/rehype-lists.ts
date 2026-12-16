import type { AstNode, AstParent } from './ast';

/**
 * Lists drawn by what they hold, decided from the Markdown while the site is built:
 *
 * - bullets that each open with a bold lead ("**Format:** …", "For **Python**, use …") become rows of a name and its
 *   description (`.docs-terms`, global.css),
 * - three or more numbered items that each open with a bold lead become steps, the markup of
 *   `@stacktape/ui-react/steps`,
 * - `<Steps>` with `<Step title="…">` writes such steps by hand, for a step whose instructions are more than a line.
 *
 * Every other list stays a plain list, and so does one in a `<div className="…">`, which lays it out its own way.
 */
export function rehypeLists() {
  return (tree: AstNode) => {
    transform(tree as AstParent, false);
  };
}

/** Names longer than this stand above their descriptions: beside them they would take half the column. */
const LONGEST_NAME_BESIDE = 34;
/** Unless every description is about this short: then both fit on one line. */
const SHORT_DESCRIPTION = 64;
const FEWEST_STEPS = 3;

/** Words that open a description and are written in lower case. Any other opening word starts a sentence. */
const LOWERCASE_NAMES = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun', 'uv', 'git', 'cron', 'psql', 'stacktape']);

type Lead = { title?: AstNode[]; body: AstNode[] };

const element = (tagName: string, properties: Record<string, unknown>, children: AstNode[]): AstParent => ({
  type: 'element',
  tagName,
  properties,
  children
});

const childrenOf = (node: AstNode) => (node.children as AstNode[] | undefined) ?? [];
const isElement = (node: AstNode | undefined, tagName: string) => node?.type === 'element' && node.tagName === tagName;
const isBlank = (node: AstNode) => node.type === 'text' && !String(node.value).trim();
const withoutBlanks = (nodes: AstNode[]) => nodes.filter((node) => !isBlank(node));
const textOf = (node: AstNode): string =>
  node.type === 'text' ? String(node.value) : childrenOf(node).map(textOf).join('');

function transform(parent: AstParent, isInsideItem: boolean) {
  parent.children = parent.children.map((node) => {
    if (!Array.isArray(node.children) || isOwnLayout(node)) return node;
    const list = isInsideItem ? node : designedList(node);
    transform(list as AstParent, isInsideItem || isElement(node, 'li'));
    return list;
  });
}

const isOwnLayout = (node: AstNode) =>
  node.type === 'mdxJsxFlowElement' &&
  node.name === 'div' &&
  ((node.attributes as AstNode[] | undefined) ?? []).some(({ name }) => name === 'className');

const designedList = (node: AstNode): AstNode => {
  if (node.type === 'mdxJsxFlowElement' && node.name === 'Steps') return stepsOf(childrenOf(node).map(writtenStep));
  if (!isElement(node, 'ul') && !isElement(node, 'ol')) return node;
  const leads = withoutBlanks(childrenOf(node)).map(leadOf);
  if (leads.includes(undefined)) return node;
  const items = leads as Lead[];
  if (node.tagName === 'ol') return items.length < FEWEST_STEPS ? node : stepsOf(items);
  if (items.length < 2 || items.some(({ title, body }) => !title || !body.length)) return node;
  const longest = (parts: AstNode[][]) => Math.max(...parts.map((nodes) => textOf(element('p', {}, nodes)).length));
  const hasLongNames = longest(items.map(({ title }) => title!)) > LONGEST_NAME_BESIDE;
  const hasShortText = longest(items.map(({ body }) => body)) <= SHORT_DESCRIPTION;
  return element(
    'ul',
    { className: ['docs-terms', ...(hasLongNames ? [hasShortText ? 'docs-terms--short' : 'docs-terms--above'] : [])] },
    items.map(({ title, body }) =>
      element('li', {}, [
        element('p', { className: ['docs-terms__name'] }, title!),
        element('div', { className: ['docs-terms__body'] }, body)
      ])
    )
  );
};

/** An item's bold lead as its title, and the rest. A lead its sentence continues ("**Deploy** the stage") has no title. */
const leadOf = (item: AstNode): Lead | undefined => {
  const blocks = withoutBlanks(childrenOf(item));
  const hasParagraph = isElement(blocks[0], 'p');
  const line = hasParagraph ? childrenOf(blocks[0]) : childrenOf(item);
  const pointer = pointerOf(line);
  if (pointer)
    return {
      title: pointer.title,
      body: hasParagraph ? [element('p', {}, pointer.text), ...blocks.slice(1)] : pointer.text
    };
  const [strong, ...rest] = hasParagraph ? withoutBlanks(line.slice(0, 1)).concat(line.slice(1)) : blocks;
  if (!isElement(strong, 'strong')) return undefined;
  const asWritten = { body: blocks };
  const lead = textOf(strong).trimEnd();
  const next = rest[0]?.type === 'text' ? String(rest[0].value) : '';
  const separator = /[:.]$/.test(lead) ? '' : next.match(/^\s*(?::|—|–)\s*/)?.[0];
  if (separator === undefined && (rest.length || blocks.length < 2 || !hasParagraph)) return asWritten;
  const description = separator ? [{ ...rest[0], value: next.slice(separator.length) }, ...rest.slice(1)] : rest;
  const text = opened(description);
  return {
    title: withoutClosingMark(childrenOf(strong)),
    body: hasParagraph ? [...(text.length ? [element('p', {}, text)] : []), ...blocks.slice(1)] : text
  };
};

/** "For **pre-built zips**, use …": what it is for, and where to go. */
const pointerOf = (line: AstNode[]): { title: AstNode[]; text: AstNode[] } | undefined => {
  const [opening, strong, next, ...rest] = line;
  if (opening?.type !== 'text' || String(opening.value).trim() !== 'For' || !isElement(strong, 'strong'))
    return undefined;
  if (next?.type !== 'text' || !String(next.value).startsWith(', ')) return undefined;
  return {
    title: opened(childrenOf(strong)),
    text: opened([{ ...next, value: String(next.value).slice(2) }, ...rest])
  };
};

/** The name stands on its own, so the colon or full stop that tied it to its sentence goes. */
const withoutClosingMark = (nodes: AstNode[]): AstNode[] => {
  const last = nodes.at(-1);
  if (last?.type === 'text')
    return [...nodes.slice(0, -1), { ...last, value: String(last.value).replace(/[:.]\s*$/, '') }];
  return nodes;
};

/** The description starts a line of its own: no leading space, and a capital where it opens with an ordinary word. */
const opened = (nodes: AstNode[]): AstNode[] => {
  const [first, ...rest] = nodes;
  if (first?.type !== 'text') return nodes;
  const text = String(first.value).trimStart();
  const word = text.match(/^[a-z]+(?=[\s,-]|$)/)?.[0];
  const value = word && !LOWERCASE_NAMES.has(word) ? text[0].toUpperCase() + text.slice(1) : text;
  return value ? [{ ...first, value }, ...rest] : rest;
};

const writtenStep = (node: AstNode): Lead | undefined => {
  if (isBlank(node)) return undefined;
  if (node.type !== 'mdxJsxFlowElement' || node.name !== 'Step')
    throw new Error('<Steps> holds <Step title="…"> only.');
  const title = (node.attributes as AstNode[]).find(({ name }) => name === 'title')?.value;
  if (typeof title !== 'string')
    throw new Error('A <Step> needs a title in quotes: <Step title="Connect your account">.');
  return { title: [{ type: 'text', value: title }], body: childrenOf(node) };
};

const stepsOf = (steps: (Lead | undefined)[]): AstParent =>
  element(
    'ol',
    { className: ['stp-ui-steps'] },
    steps
      .filter((step) => step !== undefined)
      .map(({ title, body }) =>
        element('li', { className: ['stp-ui-step'] }, [
          element('span', { className: ['stp-ui-step-mark'], ariaHidden: 'true' }, []),
          ...(title ? [element('p', { className: ['stp-ui-step__title'] }, title)] : []),
          ...(body.length ? [element('div', { className: ['stp-ui-step__body'] }, body)] : [])
        ])
      )
  );
