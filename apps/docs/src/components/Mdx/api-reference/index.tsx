/**
 * `<ApiReference />`: every property of a config type. The tree on the left is the whole schema, opened in place; the
 * right side says what the chosen property does. A short type with nothing to open is a plain list instead.
 */
import clsx from 'clsx';
import { kebabCase } from 'change-case';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, Search } from 'react-feather';
import type { ApiProperty } from '@/utils/api-reference-dto';
import { sanitizeHtml, stripHtml } from '@/utils/api-reference-text';
import {
  counted,
  getDefinition,
  getPropertyChildren,
  hasValues,
  isDiscriminatedUnion,
  PropertyDescription,
  PropertyEntry,
  ReferencePanel,
  Required,
  sortRequiredFirst,
  TypeInFull,
  TypeInRow,
  TypeValues,
  unwrapToUnion
} from './shared';
import {
  BranchName,
  pathKey,
  resolveSelection,
  TreeNav,
  useAutoOpenAncestors,
  type ResolvedNode,
  type SelectionPath
} from './tree-nav';

/** Up to here a type without anything to open is written out whole. */
const LIST_MAX = 6;

function Crumbs({ resolved, onNavigate }: { resolved: ResolvedNode; onNavigate: (path: SelectionPath) => void }) {
  const parents = resolved.breadcrumb.slice(0, -1);
  if (!parents.length) return null;
  return (
    <nav className="api-ref__crumbs" aria-label="Where the property stands">
      {parents.map((crumb) => (
        <span key={pathKey(crumb.path)}>
          <button type="button" onClick={() => onNavigate(crumb.path)}>
            {crumb.kind === 'property' ? crumb.name : crumb.label}
          </button>{' '}
          /
        </span>
      ))}
    </nav>
  );
}

function Facts({ property }: { property: ApiProperty }) {
  return (
    <dl className="api-ref__facts">
      <div>
        <dt>Type</dt>
        <dd>
          <TypeInFull typeInfo={property.typeInfo} />
        </dd>
      </div>
      {hasValues(property) && (
        <div>
          <dt>Values</dt>
          <dd>
            <TypeValues property={property} />
          </dd>
        </div>
      )}
      {property.defaultValue !== undefined && (
        <div>
          <dt>Default</dt>
          <dd>
            <code className="api-ref__type font-mono">{property.defaultValue}</code>
          </dd>
        </div>
      )}
    </dl>
  );
}

function Item({
  name,
  meta,
  description,
  onClick
}: {
  name: ReactNode;
  meta: ReactNode;
  description?: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="api-ref__item" onClick={onClick}>
      <span className="api-ref__item-name">
        {name}
        <span>{meta}</span>
      </span>
      <span>{stripHtml(description)}</span>
      <ChevronRight size={14} />
    </button>
  );
}

/** What stands inside the chosen property: its type's properties, or the types to choose from. */
function Inside({ resolved, onNavigate }: { resolved: ResolvedNode; onNavigate: (path: SelectionPath) => void }) {
  const { path } = resolved.breadcrumb[resolved.breadcrumb.length - 1];
  const union = resolved.kind === 'property' ? unwrapToUnion(resolved.property.typeInfo) : null;
  if (union) {
    const isDiscriminated = union.discriminator !== null;
    return (
      <div className="api-ref__inside">
        <h4>{isDiscriminated ? 'Types to choose from' : 'One of'}</h4>
        <div>
          {union.branches.map((branch) => (
            <Item
              key={branch.label}
              name={<BranchName branch={branch} isDiscriminated={isDiscriminated} />}
              meta={branch.properties.length > 0 && counted(branch.properties.length, 'property')}
              description={branch.shortDescription}
              onClick={() => onNavigate([...path, { kind: 'branch', label: branch.label }])}
            />
          ))}
        </div>
      </div>
    );
  }
  const children = resolved.kind === 'branch' ? null : getPropertyChildren(resolved.property.typeInfo);
  const properties =
    resolved.kind === 'branch'
      ? resolved.branch.properties
      : children?.kind === 'type-properties'
        ? children.properties
        : [];
  if (!properties.length) return null;
  return (
    <div className="api-ref__inside">
      <h4>Properties</h4>
      <div>
        {sortRequiredFirst(properties).map((property) => (
          <Item
            key={property.name}
            name={<code className="font-mono">{property.name}</code>}
            meta={property.required ? <Required /> : <TypeInRow typeInfo={property.typeInfo} />}
            description={property.shortDescription}
            onClick={() => onNavigate([...path, { kind: 'property', name: property.name }])}
          />
        ))}
      </div>
    </div>
  );
}

function Detail({ resolved, onNavigate }: { resolved: ResolvedNode; onNavigate: (path: SelectionPath) => void }) {
  const { property } = resolved;
  return (
    <>
      <Crumbs resolved={resolved} onNavigate={onNavigate} />
      <div className="api-ref__title">
        {resolved.kind === 'branch' ? (
          <BranchName branch={resolved.branch} isDiscriminated={isDiscriminatedUnion(property.typeInfo)} />
        ) : (
          <>
            <code className="font-mono">{property.name}</code>
            {property.required && <Required />}
          </>
        )}
      </div>
      {resolved.kind === 'branch' ? (
        resolved.branch.shortDescription && (
          <div
            className="api-ref__text"
            dangerouslySetInnerHTML={{ __html: sanitizeHtml(resolved.branch.shortDescription) }}
          />
        )
      ) : (
        <>
          <Facts property={property} />
          <PropertyDescription property={property} />
        </>
      )}
      <Inside resolved={resolved} onNavigate={onNavigate} />
    </>
  );
}

export function ApiReference({ definitionName }: { definitionName: string }) {
  const definition = getDefinition(definitionName);
  // Opens on the first property of the tree, so the right side is never an empty box.
  const [selectionPath, setSelectionPath] = useState<SelectionPath>(() => {
    const first = definition && sortRequiredFirst(definition.properties)[0];
    return first ? [{ kind: 'property', name: first.name }] : [];
  });
  const [openKeys, setOpenKeys] = useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const tree = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);

  useAutoOpenAncestors(selectionPath, setOpenKeys);
  // Another property starts at its own top, and its row is in sight when it was chosen on the right.
  useEffect(() => {
    detail.current?.scrollTo({ top: 0 });
    const frame = requestAnimationFrame(() => {
      const row = tree.current?.querySelector('.is-active');
      if (!tree.current || !row) return;
      const list = tree.current.getBoundingClientRect();
      const { top, bottom } = row.getBoundingClientRect();
      if (top < list.top || bottom > list.bottom) tree.current.scrollBy({ top: top - list.top - list.height / 3 });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectionPath]);

  if (!definition)
    throw new Error(`API reference definition "${definitionName}" was not found. Regenerate CLI artifacts.`);

  const { properties } = definition;
  const id = `api-ref_${kebabCase(definitionName)}`;
  const count = counted(properties.length, 'property');

  if (properties.length <= LIST_MAX && properties.every(({ typeInfo }) => !getPropertyChildren(typeInfo))) {
    return (
      <ReferencePanel id={id} name={definitionName} count={count}>
        <div className="api-ref__list">
          {sortRequiredFirst(properties).map((property) => (
            <PropertyEntry key={property.name} property={property} />
          ))}
        </div>
      </ReferencePanel>
    );
  }

  const resolved = resolveSelection(properties, definitionName, selectionPath);
  return (
    <ReferencePanel
      id={id}
      name={definitionName}
      count={count}
      action={
        <label className="api-ref__search">
          <Search size={14} />
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Find a property"
            aria-label="Find a property"
          />
        </label>
      }
    >
      <div
        className={clsx(
          'api-ref__body',
          properties.length > 12 ? 'api-ref__body--large' : properties.length > 5 && 'api-ref__body--medium'
        )}
      >
        <div className="api-ref__tree">
          <div ref={tree} className="api-ref__scroll">
            <TreeNav
              properties={properties}
              selectionPath={selectionPath}
              openKeys={openKeys}
              searchQuery={searchQuery}
              onSelect={setSelectionPath}
              onToggleOpen={(key) =>
                setOpenKeys((open) => {
                  const next = new Set(open);
                  if (!next.delete(key)) next.add(key);
                  return next;
                })
              }
            />
          </div>
        </div>
        <div ref={detail} className="api-ref__detail api-ref__scroll">
          {resolved && <Detail resolved={resolved} onNavigate={setSelectionPath} />}
        </div>
      </div>
    </ReferencePanel>
  );
}
