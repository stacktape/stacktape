/**
 * The tree of properties. A row opens what stands inside it: the properties of its type, or the types to choose from.
 * Choosing a row also shows it on the right.
 */
import clsx from 'clsx';
import { useEffect, useMemo, type ReactNode } from 'react';
import { ChevronRight } from 'react-feather';
import { codeColors } from '@/build/code-colors';
import type { ApiProperty, ApiUnionBranch } from '@/utils/api-reference-dto';
import {
  counted,
  findProperties,
  getPropertyChildren,
  isDiscriminatedUnion,
  Required,
  sortRequiredFirst,
  TypeInRow,
  unwrapToUnion
} from './shared';

const MAX_DEPTH = 6;

type SelectionSegment = { kind: 'property'; name: string } | { kind: 'branch'; label: string };

export type SelectionPath = SelectionSegment[];

const segmentToString = (segment: SelectionSegment) =>
  segment.kind === 'property' ? `p:${segment.name}` : `b:${segment.label}`;

export const pathKey = (path: SelectionPath) => path.map(segmentToString).join('/');

const ancestorKeys = (path: SelectionPath): string[] => {
  const keys: string[] = [];
  for (let i = 1; i < path.length; i++) keys.push(pathKey(path.slice(0, i)));
  return keys;
};

type CommonProps = {
  selectionKey: string;
  openKeys: Set<string>;
  onToggleOpen: (key: string) => void;
  onSelect: (path: SelectionPath) => void;
};

const propertyNodes = (properties: ApiProperty[], parentPath: SelectionPath, level: number, common: CommonProps) =>
  sortRequiredFirst(properties).map((property) => (
    <PropertyNode key={property.name} property={property} parentPath={parentPath} level={level} {...common} />
  ));

/** A row and, when it opens something, what hangs below it. That is drawn only once it is open: a whole tree is heavy. */
function TreeNode({
  path,
  name,
  type,
  renderChildren,
  selectionKey,
  openKeys,
  onToggleOpen,
  onSelect
}: {
  path: SelectionPath;
  name: ReactNode;
  type: ReactNode;
  renderChildren?: () => ReactNode;
} & CommonProps) {
  const key = pathKey(path);
  const isOpen = openKeys.has(key);
  return (
    <>
      <button
        type="button"
        className={clsx('api-ref__row', selectionKey === key && 'is-active')}
        aria-current={selectionKey === key || undefined}
        aria-expanded={renderChildren ? isOpen : undefined}
        onClick={() => {
          onSelect(path);
          if (renderChildren) onToggleOpen(key);
        }}
      >
        <span className="api-ref__row-text">
          <span className="api-ref__row-name">{name}</span>
          <span className="api-ref__row-type">{type}</span>
        </span>
        {renderChildren && <ChevronRight size={14} />}
      </button>
      {renderChildren && isOpen && (
        <div className="api-ref__branch">
          <div>{renderChildren()}</div>
        </div>
      )}
    </>
  );
}

function PropertyNode({
  property,
  parentPath,
  level,
  ...common
}: {
  property: ApiProperty;
  parentPath: SelectionPath;
  level: number;
} & CommonProps) {
  const path: SelectionPath = [...parentPath, { kind: 'property', name: property.name }];
  const children = level + 1 <= MAX_DEPTH ? getPropertyChildren(property.typeInfo) : null;
  return (
    <TreeNode
      path={path}
      name={
        <>
          <code className="font-mono">{property.name}</code>
          {property.required && <Required />}
        </>
      }
      type={<TypeInRow typeInfo={property.typeInfo} />}
      renderChildren={
        children
          ? () =>
              children.kind === 'union-branches'
                ? children.branches.map((branch) => (
                    <BranchNode
                      key={`${branch.label}-${branch.typeName ?? ''}`}
                      branch={branch}
                      isDiscriminated={children.discriminator !== null}
                      parentPath={path}
                      level={level + 1}
                      {...common}
                    />
                  ))
                : propertyNodes(children.properties, path, level + 1, common)
          : undefined
      }
      {...common}
    />
  );
}

function BranchNode({
  branch,
  isDiscriminated,
  parentPath,
  level,
  ...common
}: {
  branch: ApiUnionBranch;
  isDiscriminated: boolean;
  parentPath: SelectionPath;
  level: number;
} & CommonProps) {
  const path: SelectionPath = [...parentPath, { kind: 'branch', label: branch.label }];
  const opens = branch.properties.length > 0 && level + 1 <= MAX_DEPTH;
  return (
    <TreeNode
      path={path}
      name={<BranchName branch={branch} isDiscriminated={isDiscriminated} />}
      type={branch.properties.length > 0 ? counted(branch.properties.length, 'property') : null}
      renderChildren={opens ? () => propertyNodes(branch.properties, path, level + 1, common) : undefined}
      {...common}
    />
  );
}

/** A type to choose, by the value of `type` that chooses it, or by its name when there is none. */
export function BranchName({ branch, isDiscriminated }: { branch: ApiUnionBranch; isDiscriminated: boolean }) {
  return (
    <code className="font-mono">
      {isDiscriminated ? (
        <>
          type: <span style={{ color: codeColors.string }}>&apos;{branch.label}&apos;</span>
        </>
      ) : (
        (branch.typeName ?? branch.label)
      )}
    </code>
  );
}

export function TreeNav({
  properties,
  searchQuery,
  selectionPath,
  ...common
}: {
  properties: ApiProperty[];
  selectionPath: SelectionPath;
  searchQuery: string;
} & Omit<CommonProps, 'selectionKey'>) {
  const visible = useMemo(() => findProperties(properties, searchQuery), [properties, searchQuery]);
  if (!visible.length) return <p className="api-ref__none">No property matches “{searchQuery.trim()}”.</p>;
  return (
    <nav aria-label="Properties">
      {propertyNodes(visible, [], 0, { ...common, selectionKey: pathKey(selectionPath) })}
    </nav>
  );
}

export function useAutoOpenAncestors(
  selectionPath: SelectionPath,
  setOpenKeys: (updater: (prev: Set<string>) => Set<string>) => void
) {
  const key = pathKey(selectionPath);
  useEffect(() => {
    if (selectionPath.length === 0) return;
    const ancestors = ancestorKeys(selectionPath);
    if (ancestors.length === 0) return;
    setOpenKeys((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const ancestor of ancestors) {
        if (!next.has(ancestor)) {
          next.add(ancestor);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

/**
 * Resolve a selection path against a definition: returns the leaf property/branch and the
 * full chain of ancestors (so renderers can show a breadcrumb).
 */
export type ResolvedNode =
  | {
      kind: 'property';
      property: ApiProperty;
      parentTypeName: string;
      breadcrumb: BreadcrumbItem[];
    }
  | {
      kind: 'branch';
      property: ApiProperty;
      branch: ApiUnionBranch;
      isDiscriminated: boolean;
      parentTypeName: string;
      breadcrumb: BreadcrumbItem[];
    };

type BreadcrumbItem =
  | { kind: 'property'; name: string; path: SelectionPath }
  | { kind: 'branch'; label: string; isDiscriminated: boolean; path: SelectionPath };

export function resolveSelection(
  rootProperties: ApiProperty[],
  rootTypeName: string,
  path: SelectionPath
): ResolvedNode | null {
  if (path.length === 0) return null;

  let currentProperties: ApiProperty[] | null = rootProperties;
  let currentTypeName = rootTypeName;
  let currentProperty: ApiProperty | null = null;
  let currentBranch: ApiUnionBranch | null = null;
  let currentDiscriminated = false;

  const breadcrumb: BreadcrumbItem[] = [];

  for (let i = 0; i < path.length; i++) {
    const seg = path[i];
    const subPath = path.slice(0, i + 1);

    if (seg.kind === 'property') {
      if (!currentProperties) return null;
      const found = currentProperties.find((p) => p.name === seg.name);
      if (!found) return null;
      currentProperty = found;
      currentBranch = null;
      breadcrumb.push({ kind: 'property', name: found.name, path: subPath });
      const children = getPropertyChildren(found.typeInfo);
      if (children?.kind === 'type-properties') {
        currentProperties = children.properties;
        currentTypeName = children.typeName;
      } else if (children?.kind === 'union-branches') {
        currentProperties = null;
      } else {
        currentProperties = null;
      }
    } else {
      if (!currentProperty) return null;
      const union = unwrapToUnion(currentProperty.typeInfo);
      if (!union) return null;
      const branch = union.branches.find((b) => b.label === seg.label);
      if (!branch) return null;
      currentBranch = branch;
      currentDiscriminated = isDiscriminatedUnion(currentProperty.typeInfo);
      breadcrumb.push({ kind: 'branch', label: branch.label, isDiscriminated: currentDiscriminated, path: subPath });
      currentProperties = branch.properties;
      if (branch.typeName) currentTypeName = branch.typeName;
    }
  }

  if (currentBranch && currentProperty) {
    return {
      kind: 'branch',
      property: currentProperty,
      branch: currentBranch,
      isDiscriminated: currentDiscriminated,
      parentTypeName: currentTypeName,
      breadcrumb
    };
  }
  if (currentProperty) {
    return {
      kind: 'property',
      property: currentProperty,
      parentTypeName: currentTypeName,
      breadcrumb
    };
  }
  return null;
}
