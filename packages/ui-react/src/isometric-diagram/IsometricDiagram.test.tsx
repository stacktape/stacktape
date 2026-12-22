import type { DiagramDeployment, IsometricDiagramProps } from './IsometricDiagram.js';
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse } from 'yaml';
import { diagramDeploymentFixtures } from './deployment-fixtures.js';
import privateNetwork from './generated/security-group-templates/private-network.json' with { type: 'json' };
import { IsometricDiagram, readDiagramDeployment } from './IsometricDiagram.js';
import { getFixtureById, parseFixtureConfig } from './fixture-scenes.js';

test('renders the default empty state when no normalized config is available', () => {
  const markup = renderToStaticMarkup(<IsometricDiagram config={null} />);

  expect(markup).toContain('stp-diagram-empty');
  expect(markup).toContain('No resources to display');
});

test('lets a compiling host suppress the otherwise misleading empty state', () => {
  expect(renderToStaticMarkup(<IsometricDiagram config={null} emptyState={null} />)).toBe('');
});

test('the public component derives and renders a scene from normalized configuration', () => {
  const config = parseFixtureConfig({ fixture: getFixtureById({ id: 'simple-function-url' }) });
  const markup = renderToStaticMarkup(<IsometricDiagram config={config} ariaLabel="Fixture architecture" />);

  expect(markup).toContain('aria-label="Fixture architecture"');
  expect(markup).toContain('data-iso-kind="node"');
  expect(markup).toContain('data-iso-kind="connector-path"');
});

test('multiple diagrams keep their SVG definitions and references isolated', () => {
  const config = parseFixtureConfig({ fixture: getFixtureById({ id: 'simple-function-url' }) });
  const markup = renderToStaticMarkup(
    <>
      <IsometricDiagram config={config} />
      <IsometricDiagram config={config} />
    </>
  );
  const ids = [...markup.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
  const referencedIds = [...markup.matchAll(/url\(#([^)]+)\)/g)].map((match) => match[1]);

  expect(ids.length).toBeGreaterThan(0);
  expect(new Set(ids).size).toBe(ids.length);
  for (const referencedId of referencedIds) {
    expect(ids).toContain(referencedId);
  }
});

/** Renders without the server-rendering warning about layout effects. */
const quiet = <T,>(render: () => T) => {
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].includes('useLayoutEffect')) return;
    originalError(...args);
  };
  try {
    return render();
  } finally {
    console.error = originalError;
  }
};

const viewBox = (markup: string) => markup.match(/viewBox="([^"]+)"/)?.[1];
/** Each layer checkbox in the markup, with its name. */
const switches = (markup: string) => [...markup.matchAll(/<input type="checkbox"[^>]*\/><span>([^<]+)</g)];

describe('layers', () => {
  const config = parseFixtureConfig({ fixture: getFixtureById({ id: 'full-stack' }) });
  const markupOf = (props: Partial<IsometricDiagramProps>, shown = config) =>
    quiet(() => renderToStaticMarkup(<IsometricDiagram config={shown} animateConnectors={false} {...props} />));
  const deployed = diagramDeploymentFixtures.find(({ id }) => id === 'deployed-database-accessibility')!;

  test('opens on the application alone and offers the Infrastructure layer unchecked', () => {
    const markup = markupOf({});
    expect(switches(markup).map((match) => match[1])).toEqual(['Infrastructure']);
    expect(switches(markup)[0][0]).not.toContain('checked');
    expect(markup).not.toContain('data-iso-kind="zone"');
  });

  test('every combination of layers fits the same frame, so switching moves nothing', () => {
    const combinations = [
      { infrastructure: false, access: false },
      { infrastructure: true, access: false },
      { infrastructure: false, access: true },
      { infrastructure: true, access: true }
    ];
    const boxes = combinations.map((layers) =>
      viewBox(markupOf({ layers, deployment: deployed.deployment }, parse(deployed.yaml)))
    );
    expect(boxes[0]).toBeDefined();
    expect(new Set(boxes).size).toBe(1);
    expect(markupOf({ layers: combinations[1] })).toContain('data-iso-kind="zone"');
  });

  test('a stack with nothing under its configuration gets no Infrastructure switch', () => {
    const serverless = parseFixtureConfig({ fixture: getFixtureById({ id: 'serverless-routes' }) });
    expect(switches(markupOf({}, serverless))).toEqual([]);
    // A host that asks for the layer anyway gets the application picture.
    expect(markupOf({ layers: { infrastructure: true, access: true } }, serverless)).toBe(markupOf({}, serverless));
  });

  test('the Access layer is offered for a deployed stage that has security groups', () => {
    // No deployed stage: no switch, and asking for the layer changes nothing.
    expect(switches(markupOf({})).map((match) => match[1])).toEqual(['Infrastructure']);
    expect(markupOf({ layers: { infrastructure: false, access: true } })).toBe(markupOf({}));

    const markup = markupOf({ deployment: deployed.deployment }, parse(deployed.yaml));
    expect(switches(markup).map((match) => match[1])).toEqual(['Infrastructure', 'Access']);
    expect(markup).not.toContain('data-iso-kind="access-tag"');

    // Deployed, but nothing in a VPC: the template has no security groups to show.
    const serverless = parseFixtureConfig({ fixture: getFixtureById({ id: 'serverless-routes' }) });
    const noGroups = { template: { Resources: { Fn: { Type: 'AWS::Lambda::Function' } } }, resources: [] };
    expect(switches(markupOf({ deployment: noGroups }, serverless))).toEqual([]);
  });

  test('a deployed stage whose template cannot be read keeps the Access switch, disabled, and says why', () => {
    for (const deployment of [null, { template: 'not a template', resources: [] }]) {
      const markup = markupOf({ deployment, layers: { infrastructure: false, access: true } });
      const access = switches(markup).find((match) => match[1] === 'Access')?.[0] ?? '';
      expect(access).toContain('disabled=""');
      expect(access).not.toContain('checked');
      expect(markup).toContain('The deployed template could not be read');
      expect(markup).not.toContain('data-iso-kind="access-tag"');
    }
  });

  test('tags a deployed stage’s resources from its template and names what is open to the internet', () => {
    const markup = quiet(() =>
      renderToStaticMarkup(
        <IsometricDiagram
          config={parse(deployed.yaml)}
          deployment={deployed.deployment}
          defaultLayers={{ infrastructure: false, access: true }}
        />
      )
    );
    expect(markup).toContain('data-iso-reach="exposed"');
    expect(markup).toContain('Anything in the VPC');
    expect(markup).toContain('Only web + 203.0.113.10');
    // The tag takes the place of the `public` mark, and the note under the picture names the finding.
    expect(markup).not.toContain('data-iso-kind="public-badge"');
    expect(markup).toMatch(/Open to the internet:<\/strong>\s*publicDb\./);
    // What the icons mean is on the picture, so a padlock is not read as "secure".
    expect(markup).toContain('the internet can reach it');
    expect(markup).toContain('the internet cannot');
    // A reader who does not see the tag still hears it.
    expect(markup).toContain('aria-label="publicDb, Postgres, Open to the internet"');
  });

  test('says so when no security group opens a data store or an admin port to the internet', () => {
    const closed = diagramDeploymentFixtures.find((fixture) => fixture.id === 'deployed-private-network')!;
    const markup = quiet(() =>
      renderToStaticMarkup(
        <IsometricDiagram
          config={parse(closed.yaml)}
          deployment={closed.deployment}
          defaultLayers={{ infrastructure: false, access: true }}
        />
      )
    );
    expect(markup).toContain('No security group opens a data store or an admin port to the internet.');
    expect(markup).not.toContain('Open to the internet:');
    // A worker listens for nothing, and its tag says so.
    expect(markup).toContain('No inbound access');
  });

  test('gives no all-clear when a rule’s address range is not in the template', () => {
    const closed = diagramDeploymentFixtures.find((fixture) => fixture.id === 'deployed-private-network')!;
    const { resources } = privateNetwork;
    const deployment: DiagramDeployment = {
      ...closed.deployment,
      template: {
        Resources: {
          ...resources,
          CacheSecurityGroup: {
            ...resources.CacheSecurityGroup,
            Properties: {
              ...resources.CacheSecurityGroup.Properties,
              SecurityGroupIngress: [
                { IpProtocol: 'tcp', FromPort: 6379, ToPort: 6379, CidrIp: { Ref: 'AllowedCidr' } }
              ]
            }
          }
        }
      }
    };
    const markup = quiet(() =>
      renderToStaticMarkup(
        <IsometricDiagram
          config={parse(closed.yaml)}
          deployment={deployment}
          defaultLayers={{ infrastructure: false, access: true }}
        />
      )
    );
    expect(markup).toMatch(/Access unknown:<\/strong>\s*cache\./);
    expect(markup).not.toContain('No security group opens');
  });

  test('a host that offers no layers gets no switches', () => {
    expect(switches(markupOf({ layerChoices: [] }))).toEqual([]);
  });

  test('a host that offers no Infrastructure switch gets the application picture laid out and fitted alone', () => {
    const nextjs = parseFixtureConfig({ fixture: getFixtureById({ id: 'nextjs-hosting' }) });
    const withoutSwitch = markupOf({ layerChoices: [] }, nextjs);
    expect(withoutSwitch).not.toContain('data-iso-id="web--server"');
    expect(viewBox(withoutSwitch)).not.toBe(viewBox(markupOf({}, nextjs)));
    // A host that keeps the switch can ask for the same picture while the layer is off, and the full one when it is on.
    expect(viewBox(markupOf({ layout: 'shown-layers' }, nextjs))).toBe(viewBox(withoutSwitch));
    const infrastructure = { infrastructure: true, access: false };
    expect(viewBox(markupOf({ layout: 'shown-layers', layers: infrastructure }, nextjs))).toBe(
      viewBox(markupOf({ layers: infrastructure }, nextjs))
    );
    expect(markupOf({ layout: 'shown-layers', layers: infrastructure }, nextjs)).toContain('data-iso-id="web--server"');
  });
});

describe('controls', () => {
  const markupFor = (id: string) =>
    quiet(() =>
      renderToStaticMarkup(
        <IsometricDiagram config={parseFixtureConfig({ fixture: getFixtureById({ id }) })} animateConnectors={false} />
      )
    );

  test('a small picture has no search box and no zoom buttons', () => {
    const markup = markupFor('simple-function-url');
    expect(markup).not.toContain('Find resource');
    expect(markup).not.toContain('Zoom in');
    expect(markup).not.toContain('Reset view');
  });

  test('a larger picture has them', () => {
    const markup = markupFor('serverless-routes');
    expect(markup).toContain('aria-label="Find resource"');
    expect(markup).toContain('aria-label="Zoom in"');
    expect(markup).toContain('aria-label="Reset view"');
  });

  test('a small picture is not enlarged past the size its shapes were drawn for', () => {
    const markup = markupFor('simple-function-url');
    const [, , width, height] = (viewBox(markup) ?? '').split(' ').map(Number);
    const style = markup.match(/class="stp-diagram__canvas" style="([^"]+)"/)?.[1] ?? '';
    expect(Number(style.match(/max-width:([\d.]+)px/)?.[1])).toBeCloseTo(width * 1.15, 1);
    expect(Number(style.match(/max-height:([\d.]+)px/)?.[1])).toBeCloseTo(height * 1.15, 1);
  });
});

describe('reading a deployment', () => {
  test('keeps readable resources and skips the rest', () => {
    expect(readDiagramDeployment(null)).toBeNull();
    expect(readDiagramDeployment({ template: { Resources: [] }, resources: [] })).toBeNull();
    expect(
      readDiagramDeployment({
        template: { Resources: { Db: { Type: 'AWS::RDS::DBInstance' } } },
        resources: [
          { name: 'db', type: 'relational-database', logicalIds: ['Db', 7] },
          { name: 3, type: 'function', logicalIds: [] },
          'nonsense'
        ]
      })
    ).toEqual({
      resources: { Db: { Type: 'AWS::RDS::DBInstance' } },
      stacktapeResources: [{ name: 'db', type: 'relational-database', logicalIds: ['Db'] }]
    });
  });
});

/** How many connectors have a dot running along them. */
const flows = (markup: string) => markup.match(/<animateMotion/g)?.length ?? 0;
const arrow = (markup: string) => Number(markup.match(/<marker[^>]*markerWidth="([^"]+)"/)?.[1]);

describe('connector flow', () => {
  const config = parseFixtureConfig({ fixture: getFixtureById({ id: 'full-stack' }) });
  const markupOf = (props: Partial<IsometricDiagramProps>) =>
    quiet(() => renderToStaticMarkup(<IsometricDiagram config={config} {...props} />));
  const { resources }: { resources: Record<string, unknown> } = config;
  const names = Object.keys(resources);
  const pointedAt = (props: Partial<IsometricDiagramProps> = {}) =>
    names.map((name) => flows(markupOf({ connectorFlow: 'pointed-at', hoveredResource: name, ...props })));

  test('runs along every connector unless the host asks for a still picture', () => {
    expect(flows(markupOf({}))).toBeGreaterThan(1);
    expect(markupOf({ connectorFlow: 'always' })).toBe(markupOf({}));
    expect(flows(markupOf({ connectorFlow: 'pointed-at' }))).toBe(0);
  });

  test('a still picture has larger arrowheads, and flows only along what the pointed-at resource connects to', () => {
    expect(arrow(markupOf({ connectorFlow: 'pointed-at' }))).toBeGreaterThan(arrow(markupOf({})));
    const all = flows(markupOf({}));
    expect(Math.max(...pointedAt())).toBeGreaterThan(0);
    for (const count of pointedAt()) expect(count).toBeLessThan(all);
    expect(Math.max(...pointedAt({ animateConnectors: false }))).toBe(0);
  });

  test('nothing flows to or from a resource that is still being created', () => {
    const creating = Object.fromEntries(names.map((name) => [name, 'creating' as const]));
    expect(Math.max(...pointedAt({ resourceProgress: creating }))).toBe(0);
  });
});
