import type { StacktapeConfig } from '@stacktape/config';
import { ResourceShape } from '@stacktape/ui-react/resource-shape';
import { Spinner } from '@stacktape/ui-react/spinner';
import { Suspense, useMemo, type ReactNode } from 'react';
import { Diagram } from '../../components/lazy-diagram';
import type { ConfigResources } from '../../config-resources';
import { partName } from '../../part-names';
import { useMediaQuery } from '../../workspace/use-media-query';
import { StatusMark, type RunContext } from './DeploySteps';
import { isDone, isWorking, PART_WORDS, type PartStatus } from './run-state';
import { capitalize } from './target';

/** What each part says in the picture's and the list's label: a green dot once it is there, a grey one until then. */
const partLabel = (status: PartStatus) => {
  const text = PART_WORDS[status];
  return text === undefined ? [] : [{ tone: isDone(status) ? ('ok' as const) : ('unknown' as const), text }];
};

/** Pressing a part does nothing here: its settings were Review's, and what it is made of is in the steps. */
const ignorePress = () => {};

/**
 * The parts of the app as the deploy makes them. Wide enough, it is the picture Review showed, filling in, and it is
 * what Live opens with; on a phone its labels would be too small to read, so there the parts are a list.
 */
export function RunParts({
  resources,
  services,
  statuses,
  caption,
  isLive
}: {
  resources: ConfigResources;
  services: RunContext['services'];
  statuses: Readonly<Record<string, PartStatus>>;
  caption?: ReactNode;
  /** Everything is there: traffic runs along the lines. */
  isLive: boolean;
}) {
  const isPhone = useMediaQuery('(max-width: 760px)');
  const isStacked = useMediaQuery('(max-width: 1020px)');
  // The same names Review used ("Postgres database"), so the picture does not change its words between steps.
  // One object per set of names: a new object would lay the picture out again on every progress event.
  const titleKey = JSON.stringify(
    Object.entries(resources).map(([name, resource]) => [name, capitalize(partName(name, resource, services))])
  );
  const titles = useMemo(
    () => Object.fromEntries(JSON.parse(titleKey) as Array<[string, string]>) as Record<string, string>,
    [titleKey]
  );

  if (isPhone) {
    return (
      <section aria-label="App resources" className="w-card w-run-diagram r-parts">
        {caption !== undefined && <p className="r-parts-caption">{caption}</p>}
        <ul>
          {Object.entries(resources).map(([name, resource]) => (
            <li className={`is-${statuses[name]}`} key={name}>
              <ResourceShape resourceType={resource.type} size={18} />
              <span className="r-part-name">
                {titles[name]} <span className="r-part-id">{name}</span>
              </span>
              <span className={`r-part-status${isDone(statuses[name]!) ? ' is-done' : ''}`}>
                {isWorking(statuses[name]!) && <StatusMark size="small" status="running" />}
                {PART_WORDS[statuses[name]!]}
              </span>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  return (
    <section aria-label="Diagram" className="w-card w-run-diagram">
      {caption !== undefined && <p className="w-run-parts">{caption}</p>}
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        }
      >
        <Diagram
          // Only what AWS is creating now moves by itself, so the picture is calm once the app is live.
          connectorFlow="pointed-at"
          ariaLabel={isLive ? 'Diagram of deployed resources' : 'Diagram of resources being deployed'}
          config={{ resources } as unknown as StacktapeConfig}
          hint=""
          initialZoom={1}
          // The same picture as Review, without layer switches.
          layerChoices={[]}
          bastionTunnels
          framePadding={isStacked ? 24 : 48}
          maxFitScale={1.5}
          minLabelSize={12}
          onSelectResource={ignorePress}
          resourceProgress={Object.fromEntries(
            Object.entries(statuses).map(([name, status]) => [
              name,
              isWorking(status) ? 'creating' : status === 'waiting' || status === 'removed' ? 'pending' : 'ready'
            ])
          )}
          resourceTitles={titles}
          statuses={Object.fromEntries(Object.entries(statuses).map(([name, status]) => [name, partLabel(status)]))}
          style={{ width: '100%', height: '100%' }}
        />
      </Suspense>
    </section>
  );
}
