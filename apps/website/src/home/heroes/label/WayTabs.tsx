import { getConsoleUrl } from '@stacktape/analytics/marketing';
import { Tabs } from '@stacktape/ui-react/tabs';
import { useEffect, useState } from 'react';
import '@stacktape/design-tokens/brand/controls.css';
import { WAY_TABS_ID } from './way-tabs-id';

const WAYS = [
  { value: 'local', label: 'Setup wizard', panelId: 'lb-way-local' },
  // A link, so it opens the Console when scripting is off, and in a new tab on a modified click.
  {
    value: 'web',
    label: 'Sign up',
    panelId: 'lb-way-web',
    href: getConsoleUrl({ path: '/sign-up', source: 'website', placement: 'home_hero' })
  }
] as const;

type Way = (typeof WAYS)[number]['value'];

/**
 * The two ways to start, as the site's ordinary tabs: the same component and look as the command's package manager
 * tabs. The panes are in the page already; the tabs only decide which one can be seen and used.
 */
export function WayTabs() {
  const [way, setWay] = useState<Way>('local');

  useEffect(() => {
    for (const { value, panelId } of WAYS) document.getElementById(panelId)?.toggleAttribute('inert', value !== way);
  }, [way]);

  return (
    <Tabs
      appearance="segmented"
      ariaLabel="How to start"
      className="brand-tabs lb__ways"
      id={WAY_TABS_ID}
      onValueChange={setWay}
      size="small"
      tabs={WAYS}
      value={way}
      width="fit"
    />
  );
}
