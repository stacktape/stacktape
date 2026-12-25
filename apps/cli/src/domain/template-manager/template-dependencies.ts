/** The resources of the template that a resource refers to or lists in `DependsOn`. */
export const getTemplateDependencies = (resource: object | undefined, logicalIds: ReadonlySet<string>) => {
  const found = new Set<string>();
  const addFromSub = (value: unknown) => {
    const [text, variables] = [value].flat() as unknown[];
    for (const [, token = ''] of String(text).matchAll(/\$\{([^!}][^}]*)\}/g)) {
      // A whole token in the function's own map is a variable: a mapped `Role` leaves `Role.Arn` a reference.
      const [name = ''] = token.split('.');
      if (logicalIds.has(name) && !Object.hasOwn(variables ?? {}, token)) found.add(name);
    }
  };
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'Ref' && typeof item === 'string' && logicalIds.has(item)) found.add(item);
      if (key === 'Fn::GetAtt') {
        const name = Array.isArray(item) ? item[0] : String(item).split('.')[0];
        if (logicalIds.has(name)) found.add(name);
      }
      if (key === 'Fn::Sub') addFromSub(item);
      visit(item);
    }
  };
  const { Properties, DependsOn } = (resource ?? {}) as { Properties?: unknown; DependsOn?: string | string[] };
  visit(Properties);
  for (const name of [DependsOn ?? []].flat()) if (logicalIds.has(name)) found.add(name);
  return found;
};
