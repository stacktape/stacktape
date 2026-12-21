import { parseDocument, isMap, isSeq, isScalar, isPair } from 'yaml';

type HoverData = { line: number; character: number; length: number; docs: string };

// The `short---long---link` format from the schema is split and rejoined into clean markdown.
const formatHoverMarkdown = (description: string, defaultValue?: string): string => {
  const [short, long, link] = description.split('---').map((s) => s.trim());
  const parts: string[] = [];
  if (short) parts.push(short);
  if (long) parts.push(long);
  if (defaultValue != null) parts.push(`**Default**: \`${defaultValue}\``);
  if (link && /^https?:\/\//.test(link)) parts.push(`[Documentation ↗](${link})`);
  return parts.join('\n\n');
};

/** A schema default as the hover shows it: a list as JSON, not as its items joined with commas. */
const defaultText = (value: unknown): string | undefined =>
  value === undefined || value === null
    ? undefined
    : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : JSON.stringify(value);

// --- Schema helpers ---

const resolveRef = (root: Record<string, unknown>, ref: string): Record<string, unknown> | null => {
  const parts = ref.replace(/^#\//, '').split('/');
  let current: unknown = root;
  for (const part of parts) {
    current = (current as Record<string, unknown>)?.[part];
    if (current == null) return null;
  }
  return current as Record<string, unknown>;
};

const resolve = (schema: unknown, root: Record<string, unknown>, depth = 0): Record<string, unknown> | null => {
  if (!schema || typeof schema !== 'object' || depth > 20) return null;
  const s = schema as Record<string, unknown>;
  if (typeof s.$ref === 'string') return resolve(resolveRef(root, s.$ref), root, depth + 1);
  return s;
};

const getTypeValue = (yamlMap: unknown): string | null => {
  if (!isMap(yamlMap)) return null;
  for (const pair of yamlMap.items) {
    if (isPair(pair) && isScalar(pair.key) && String(pair.key.value) === 'type' && isScalar(pair.value)) {
      return String(pair.value.value);
    }
  }
  return null;
};

const resolveForNode = (
  schema: unknown,
  yamlNode: unknown,
  root: Record<string, unknown>
): { schema: Record<string, unknown> | null; defDesc?: string } => {
  const s = resolve(schema, root);
  if (!s) return { schema: null };

  const alts = (s.anyOf || s.oneOf) as unknown[] | undefined;
  if (alts && isMap(yamlNode)) {
    const typeVal = getTypeValue(yamlNode);
    if (typeVal) {
      for (const alt of alts) {
        const r = resolve(alt, root);
        if (!r) continue;
        const props = r.properties as Record<string, unknown> | undefined;
        const tp = resolve(props?.type, root);
        if (tp?.const === typeVal || (Array.isArray(tp?.enum) && (tp.enum as unknown[]).includes(typeVal))) {
          return { schema: r, defDesc: r.description as string | undefined };
        }
      }
    }
    for (const alt of alts) {
      const r = resolve(alt, root);
      if (r?.properties) return { schema: r };
    }
    return { schema: resolve(alts[0], root) };
  }

  return { schema: s };
};

// Resolve a $ref while preserving sibling properties (e.g. description alongside $ref)
const resolvePreservingSiblings = (raw: unknown, root: Record<string, unknown>): Record<string, unknown> | null => {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const resolved = resolve(obj, root);
  if (!resolved) return null;
  // When $ref coexists with description (common in Stacktape schema), merge them
  if (typeof obj.$ref === 'string' && obj.description && !resolved.description) {
    return { ...resolved, description: obj.description };
  }
  return resolved;
};

const findPropSchema = (
  parent: Record<string, unknown> | null,
  key: string,
  root: Record<string, unknown>
): Record<string, unknown> | null => {
  if (!parent) return null;

  const props = parent.properties as Record<string, unknown> | undefined;
  if (props?.[key]) return resolvePreservingSiblings(props[key], root);

  if (Array.isArray(parent.allOf)) {
    for (const sub of parent.allOf) {
      const result = findPropSchema(resolve(sub, root), key, root);
      if (result) return result;
    }
  }

  if (parent.patternProperties && typeof parent.patternProperties === 'object') {
    for (const [pattern, schema] of Object.entries(parent.patternProperties as Record<string, unknown>)) {
      try {
        if (new RegExp(pattern).test(key)) return resolvePreservingSiblings(schema, root);
      } catch {
        /* invalid regex, skip */
      }
    }
  }

  if (parent.additionalProperties && typeof parent.additionalProperties === 'object') {
    return resolvePreservingSiblings(parent.additionalProperties, root);
  }

  return null;
};

// --- Position helpers ---

const buildLineStarts = (code: string): number[] => {
  const starts = [0];
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '\n') starts.push(i + 1);
  }
  return starts;
};

const offsetToLineCol = (offset: number, lineStarts: number[]): [number, number] => {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return [lo, offset - lineStarts[lo]];
};

// --- Hover collection ---

const collectHovers = (
  node: unknown,
  schema: unknown,
  root: Record<string, unknown>,
  hovers: HoverData[],
  lineStarts: number[],
  defDesc?: string
) => {
  if (!schema || !node) return;

  if (isMap(node)) {
    const { schema: resolved, defDesc: dd } = resolveForNode(schema, node, root);
    if (!resolved) return;
    const currentDefDesc = dd || defDesc;

    for (const pair of node.items) {
      if (!isPair(pair) || !isScalar(pair.key)) continue;

      const key = String(pair.key.value);
      const keyRange = pair.key.range;
      if (!keyRange) continue;

      const propSchema = findPropSchema(resolved, key, root);
      if (!propSchema) continue;

      // Always hover on the KEY — matches Monaco yaml-language-server behavior.
      // Description priority: property schema description → definition description (for discriminator keys like `type`)
      const desc = (propSchema.description || propSchema.markdownDescription) as string | undefined;
      const hoverDesc = desc || (key === 'type' ? currentDefDesc : undefined);
      if (hoverDesc) {
        const [line, col] = offsetToLineCol(keyRange[0], lineStarts);
        hovers.push({
          line,
          character: col,
          length: keyRange[1] - keyRange[0],
          docs: formatHoverMarkdown(hoverDesc, defaultText(propSchema.default))
        });
      }

      if (isMap(pair.value) || isSeq(pair.value)) {
        collectHovers(pair.value, propSchema, root, hovers, lineStarts, currentDefDesc);
      }
    }
  }

  if (isSeq(node)) {
    const s = resolve(schema, root);
    const itemSchema = s?.items;
    if (itemSchema && !Array.isArray(itemSchema)) {
      for (const item of node.items) {
        if (isMap(item) || isSeq(item)) {
          collectHovers(item, itemSchema, root, hovers, lineStarts);
        }
      }
    }
  }
};

// Resolve properties against the entire configuration, including lines hidden by focus markers.
export const computeYamlHovers = async (code: string): Promise<HoverData[]> => {
  const doc = parseDocument(code);
  if (!isMap(doc.contents)) return [];
  const { default: schema } = await import('@stacktape/config/config-schema.json', { with: { type: 'json' } });
  const hovers: HoverData[] = [];
  collectHovers(doc.contents, schema, schema, hovers, buildLineStarts(code));
  return hovers;
};
