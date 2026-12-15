/**
 * What the config reference and the CLI reference share: the data helpers, and the small parts both draw. The look is in
 * `styles/api-reference.css`.
 *
 * Type names are kept verbatim (PascalCase). No humanization.
 */
import { Fragment, type ReactNode } from 'react';
import { codeColors } from '@/build/code-colors';
import { apiReferenceDefinitions } from 'virtual:stacktape/api-reference-data';
import { colors } from '@/styles/variables';
import type { ApiProperty, ApiTypeInfo, ApiUnionBranch } from '@/utils/api-reference-dto';
import { sanitizeHtml, stripHtml } from '@/utils/api-reference-text';

export const getDefinition = (name: string) => apiReferenceDefinitions[name] || null;

const getTypeSummary = (typeInfo: ApiTypeInfo): string => {
  if (typeInfo.kind === 'array') return `${getTypeSummary(typeInfo.itemType)}[]`;
  if (typeInfo.kind === 'reference') return typeInfo.typeName;
  if (typeInfo.kind === 'union') return typeInfo.branches.map((branch) => branch.label).join(' | ');
  if (typeInfo.kind === 'primitive') {
    if (typeInfo.constValue !== undefined) return String(typeInfo.constValue);
    if (typeInfo.enumValues?.length) return typeInfo.enumValues.map(String).join(' | ');
    return typeInfo.types.join(' | ');
  }
  return 'unknown';
};

/** The properties a search finds (by name, text or type), the required ones first. */
export const findProperties = (properties: ApiProperty[], searchQuery: string): ApiProperty[] => {
  const query = searchQuery.trim().toLowerCase();
  if (!query) return sortRequiredFirst(properties);
  return sortRequiredFirst(
    properties.filter((property) =>
      [
        property.name,
        stripHtml(property.shortDescription),
        stripHtml(property.longDescription),
        getTypeSummary(property.typeInfo),
        property.inheritedFrom || ''
      ]
        .join(' ')
        .toLowerCase()
        .includes(query)
    )
  );
};

/** Required first; otherwise the schema's own order, which is intentional (`username` before `password`). */
export const sortRequiredFirst = (properties: ApiProperty[]): ApiProperty[] =>
  properties.toSorted((a, b) => Number(b.required) - Number(a.required));

/** The v3 archive's tables still draw themselves with these. */
export const tokens = {
  surface: colors.sheet,
  surfaceSunken: 'var(--brand-inset)',
  subtleBorder: 'var(--docs-hair)',
  text: colors.text,
  mutedText: 'rgba(255, 255, 255, 0.62)',
  dimText: 'rgba(255, 255, 255, 0.42)',
  brandBg: 'rgba(54, 190, 190, 0.08)',
  brandBorder: 'rgba(54, 190, 190, 0.36)',
  /** The colours of the code blocks (`build/code-theme.ts`), so a type reads the same here and in an example. */
  syntax: { type: codeColors.call, primitive: codeColors.keyword, string: codeColors.string },
  /** A panel: the sheet's hairline, drawn as a shadow so it does not change the panel's size. */
  panelShadow: 'inset 0 0 0 1px var(--docs-sheet-border)'
};

/** The required marker of the v3 references (`.stp-required` in global.css). */
export function RequiredPill({ label = 'required' }: { label?: string }) {
  return <span className="stp-required">{label}</span>;
}

/* --------------------------------------------------------------------------------------------
 * Type-info helpers.
 * -------------------------------------------------------------------------------------------- */

/**
 * Sort enum values for display. When every value is a number, sort numerically (so `1, 14, 90,
 * 120` doesn't get shuffled lexicographically). Otherwise preserve original schema order.
 */
const sortEnumValuesForDisplay = (values: (string | number)[]): (string | number)[] => {
  const allNumeric = values.length > 0 && values.every((v) => typeof v === 'number');
  if (!allNumeric) return values;
  return [...values].toSorted((a, b) => (a as number) - (b as number));
};

/** True if this property's typeInfo is (or wraps an array of) a discriminated union. */
export const isDiscriminatedUnion = (typeInfo: ApiTypeInfo) => {
  if (typeInfo.kind === 'union') return Boolean(typeInfo.discriminator);
  if (typeInfo.kind === 'array' && typeInfo.itemType.kind === 'union') {
    return Boolean(typeInfo.itemType.discriminator);
  }
  return false;
};

/** Unwrap a property typeInfo to a union if it (or its array item) is one. */
export const unwrapToUnion = (typeInfo: ApiTypeInfo) => {
  if (typeInfo.kind === 'union') return typeInfo;
  if (typeInfo.kind === 'array' && typeInfo.itemType.kind === 'union') return typeInfo.itemType;
  return null;
};

/** Unwrap a property typeInfo to a referenced type name if it (or its array item) is a reference. */
const unwrapToReferenceName = (typeInfo: ApiTypeInfo): string | null => {
  if (typeInfo.kind === 'reference') return typeInfo.typeName;
  if (typeInfo.kind === 'array' && typeInfo.itemType.kind === 'reference') return typeInfo.itemType.typeName;
  return null;
};

type PropertyChildren =
  | { kind: 'union-branches'; branches: ApiUnionBranch[]; discriminator: string | null }
  | { kind: 'type-properties'; typeName: string; properties: ApiProperty[] };

/**
 * Resolve a property's "navigable children": either branches of a discriminated/non-discriminated
 * union, or the properties of a referenced named type. Returns null if the property is a leaf.
 * This is what makes nested type-properties first-class.
 */
export const getPropertyChildren = (typeInfo: ApiTypeInfo): PropertyChildren | null => {
  const union = unwrapToUnion(typeInfo);
  if (union) {
    return { kind: 'union-branches', branches: union.branches, discriminator: union.discriminator };
  }
  const refName = unwrapToReferenceName(typeInfo);
  if (refName) {
    const def = getDefinition(refName);
    if (def && def.properties.length > 0) {
      return { kind: 'type-properties', typeName: refName, properties: def.properties };
    }
  }
  return null;
};

/* --------------------------------------------------------------------------------------------
 * Types.
 * -------------------------------------------------------------------------------------------- */

const Literal = ({ value }: { value: string | number | boolean }) => (
  <span style={{ color: typeof value === 'string' ? codeColors.string : codeColors.value }}>
    {typeof value === 'string' ? `'${value}'` : String(value)}
  </span>
);

const joined = (parts: { key: string; node: ReactNode }[]) =>
  parts.map(({ key, node }, index) => (
    <Fragment key={key}>
      {index > 0 && ' | '}
      {node}
    </Fragment>
  ));

const TypeName = ({ name }: { name: string }) => <span className="is-type">{name}</span>;

const primitiveName = (type: string) => (type === 'integer' ? 'number' : type);

/** A type as TypeScript writes it. */
function TypeText({ typeInfo }: { typeInfo: ApiTypeInfo }): ReactNode {
  switch (typeInfo.kind) {
    case 'array': {
      const { itemType } = typeInfo;
      const several =
        itemType.kind === 'union' || (itemType.kind === 'primitive' && (itemType.enumValues?.length ?? 0) > 1);
      return (
        <>
          {several && '('}
          <TypeText typeInfo={itemType} />
          {several && ')'}
          []
        </>
      );
    }
    case 'reference':
      return <TypeName name={typeInfo.typeName} />;
    case 'union':
      return joined(
        typeInfo.branches.map(({ label, typeName }) => ({
          key: typeName ?? label,
          node: typeName ? <TypeName name={typeName} /> : typeInfo.discriminator ? <Literal value={label} /> : label
        }))
      );
    case 'primitive':
      if (typeInfo.constValue !== undefined) return <Literal value={typeInfo.constValue} />;
      if (typeInfo.enumValues?.length) {
        return joined(
          sortEnumValuesForDisplay(typeInfo.enumValues).map((value) => ({
            key: String(value),
            node: <Literal value={value} />
          }))
        );
      }
      return typeInfo.types.map(primitiveName).join(' | ');
    default:
      return 'unknown';
  }
}

/** The listed values of a type (`'arm64'`, `'x86_64'`), also of a list of them. */
const getValues = (typeInfo: ApiTypeInfo) => {
  const item = typeInfo.kind === 'array' ? typeInfo.itemType : typeInfo;
  return item.kind === 'primitive' && item.enumValues?.length ? sortEnumValuesForDisplay(item.enumValues) : undefined;
};

const baseType = (typeInfo: ApiTypeInfo) => {
  const item = typeInfo.kind === 'array' ? typeInfo.itemType : typeInfo;
  if (item.kind !== 'primitive') return '';
  return `${item.types.map(primitiveName).join(' | ')}${typeInfo.kind === 'array' ? '[]' : ''}`;
};

/** The type in a few words, for a row that has room for one line: a long choice is counted, not cut off. */
export function TypeInRow({ typeInfo }: { typeInfo: ApiTypeInfo }) {
  const isList = typeInfo.kind === 'array';
  const union = unwrapToUnion(typeInfo);
  if (union && (union.discriminator || union.branches.length > 2)) {
    const kinds = `${union.branches.length} ${union.branches.length === 1 ? 'type' : 'types'}`;
    return <>{isList ? `list of ${kinds}` : union.branches.length === 1 ? kinds : `one of ${kinds}`}</>;
  }
  const values = getValues(typeInfo);
  if (values && values.join('').length > 18) {
    return <>{isList ? `list of ${values.length} values` : `one of ${values.length} values`}</>;
  }
  return (
    <code className="api-ref__type font-mono">
      <TypeText typeInfo={typeInfo} />
    </code>
  );
}

/** The type in full. Listed values have a line of their own (`TypeValues`), so here only their type is named. */
export function TypeInFull({ typeInfo }: { typeInfo: ApiTypeInfo }) {
  // A long choice is listed below with what each type is for; its names alone would only fill the line.
  if ((unwrapToUnion(typeInfo)?.branches.length ?? 0) > 4) return <TypeInRow typeInfo={typeInfo} />;
  return (
    <code className="api-ref__type font-mono">
      {getValues(typeInfo) ? baseType(typeInfo) : <TypeText typeInfo={typeInfo} />}
    </code>
  );
}

export const hasValues = (property: ApiProperty) => getValues(property.typeInfo) !== undefined;

export function TypeValues({ property }: { property: ApiProperty }) {
  return (
    <div className="api-ref__values">
      {getValues(property.typeInfo)?.map((value) => (
        <code key={value} className={`font-mono${String(value) === property.defaultValue ? ' is-default' : ''}`}>
          {value}
        </code>
      ))}
    </div>
  );
}

/* --------------------------------------------------------------------------------------------
 * Parts of both references.
 * -------------------------------------------------------------------------------------------- */

export function Required({ label = 'required' }: { label?: string }) {
  return <span className="api-ref__required">{label}</span>;
}

export function PropertyDescription({ property }: { property: ApiProperty }) {
  if (!stripHtml(property.shortDescription) && !property.longDescription) return null;
  return (
    <div
      className="api-ref__text"
      dangerouslySetInnerHTML={{ __html: sanitizeHtml(property.shortDescription + property.longDescription) }}
    />
  );
}

/** A property with everything about it written out, for references with nothing to open. */
export function PropertyEntry({ property, requiredLabel }: { property: ApiProperty; requiredLabel?: string }) {
  return (
    <div className="api-ref__entry">
      <div>
        <code className="api-ref__key font-mono">{property.name}</code>
        <div className="api-ref__entry-type">
          <TypeInFull typeInfo={property.typeInfo} />
          {property.defaultValue !== undefined && (
            <span>
              default <code className="font-mono">{property.defaultValue}</code>
            </span>
          )}
          {property.required && <Required label={requiredLabel} />}
        </div>
      </div>
      <div>
        <PropertyDescription property={property} />
        {hasValues(property) && <TypeValues property={property} />}
      </div>
    </div>
  );
}

export function ReferencePanel({
  id,
  name,
  count,
  action,
  children
}: {
  id: string;
  name: string;
  count?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="api-ref">
      <div className="api-ref__bar">
        <code className="api-ref__name font-mono">{name}</code>
        {count && <span className="api-ref__count">{count}</span>}
        {action}
      </div>
      {children}
    </section>
  );
}

export const counted = (count: number, one: string) => `${count} ${count === 1 ? one : `${one.replace(/y$/, 'ie')}s`}`;
