import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { getNodeAppearance } from '../isometric-diagram/node-appearance.js';
import { RESOURCE_VISUALS } from '../resource-icon/catalog.js';
import { ResourceShape } from './ResourceShape.js';

const types = Object.keys(RESOURCE_VISUALS);

describe('ResourceShape', () => {
  test('draws every catalogued type as the shape its diagram node has, fitted to a square', () => {
    for (const type of types) {
      const markup = renderToStaticMarkup(<ResourceShape resourceType={type} size={32} />);
      expect(markup).toContain(`data-resource-shape="${getNodeAppearance(type).shape}"`);
      const viewBox = markup
        .match(/viewBox="([^"]+)"/)?.[1]
        ?.split(' ')
        .map(Number);
      expect(viewBox).toHaveLength(4);
      expect(viewBox?.every(Number.isFinite)).toBe(true);
      expect(viewBox?.[2]).toBe(viewBox?.[3]);
      expect(viewBox?.[2]).toBeGreaterThan(0);
    }
  });

  test('is hidden from assistive technology unless it is given a label', () => {
    expect(renderToStaticMarkup(<ResourceShape resourceType="bucket" size={20} />)).toContain('aria-hidden="true"');
    const labelled = renderToStaticMarkup(<ResourceShape label="S3 bucket" resourceType="bucket" size={20} />);
    expect(labelled).toContain('role="img"');
    expect(labelled).toContain('aria-label="S3 bucket"');
  });

  test('draws one copy without the diagram shadow, and keeps gradient ids apart on one page', () => {
    const markup = renderToStaticMarkup(
      <>
        <ResourceShape resourceType="relational-database" size={32} />
        <ResourceShape resourceType="redis" size={32} />
      </>
    );
    expect(markup).not.toContain('filter=');
    const ids = [...markup.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('draws an unknown type as the generic construct', () => {
    expect(renderToStaticMarkup(<ResourceShape resourceType="something-new" size={20} />)).toContain(
      'data-resource-shape="construct"'
    );
  });
});
