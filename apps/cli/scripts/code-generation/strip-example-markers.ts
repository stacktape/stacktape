/**
 * Generation-time processing of embedded examples in schema descriptions.
 *
 * Examples are authored in the source *.d.ts with focus markers (# stp-focus / // stp-focus) and with the
 * comment-terminating star-slash sequence escaped as `*\/` (so a glob like `**\/*.html` does not end the JSDoc block).
 * Neither belongs in what users see. This module removes focus-marker lines from fenced code blocks and unescapes the
 * escaped `*\/` back to a real star-slash, so the published JSON schema `description` (editor hover + docs) is clean.
 */
const FENCE_OPEN = /^```[a-zA-Z0-9]+\s*$/;
const FENCE_CLOSE = /^```\s*$/;
export const cleanExampleText = (description: string): string => {
  const out: string[] = [];
  let inFence = false;

  for (const line of description.split('\n')) {
    if (!inFence) {
      inFence = FENCE_OPEN.test(line);
      out.push(line);
      continue;
    }
    if (FENCE_CLOSE.test(line.trim())) {
      inFence = false;
      out.push(line);
      continue;
    }
    // Markers may be standalone (`# stp-focus` on its own line) or trailing comments on a content line
    // (e.g. `- # stp-focus`, which the YAML parser ignores but must not reach the rendered docs).
    const marker = line.match(/^(.*?)[ \t]*(?:#|\/\/)[ \t]*stp-(?:end-)?focus[ \t]*$/);
    if (marker) {
      if (marker[1].trim() !== '') out.push(marker[1].replaceAll('*\\/', '*/'));
      continue;
    }
    out.push(line.replaceAll('*\\/', '*/'));
  }

  return out.join('\n');
};

// Walk a JSON-schema object, cleaning every `description` and mirroring the result into `markdownDescription`.
//
// VS Code and the Red Hat YAML extension render schema `description` as (mostly) plain text in hovers,
// but `markdownDescription` as full Markdown — headings (`####`), bold, and fenced code blocks. The
// `description` field is kept for other consumers (docs enhancer, llm-docs, zod `.describe()`).
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const stripNode = (node: unknown): void => {
  if (Array.isArray(node)) {
    node.forEach(stripNode);
    return;
  }
  if (isRecord(node)) {
    if (typeof node.description === 'string') {
      if (node.description.includes('```')) node.description = cleanExampleText(node.description);
      node.markdownDescription = node.description;
    }
    for (const key of Object.keys(node)) {
      // Skip the STRING description/markdownDescription of this node (handled above), but still recurse
      // into child VALUES — including a config property literally named `description`/`markdownDescription`.
      if ((key === 'description' || key === 'markdownDescription') && typeof node[key] === 'string') continue;
      stripNode(node[key]);
    }
  }
};

/** Strips the example markers from every description in `schema`, in place, and returns it. */
export const stripExampleMarkersInSchema = <Schema>(schema: Schema): Schema => {
  stripNode(schema);
  return schema;
};
