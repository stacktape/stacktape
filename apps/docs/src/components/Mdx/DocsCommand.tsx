import { CommandLine } from '@stacktape/ui-react/command-line';
import { detectInstallPlatform, type InstallOs } from '@stacktape/ui-react/install-platform';
import { Tabs } from '@stacktape/ui-react/tabs';
import { useEffect, useId, useRef, useState } from 'react';
import type { CommandTab } from '@/build/code-block';
import { trackCopiedCode } from '@/utils/analytics';

/**
 * A command a reader types, drawn as the Console draws one (`@stacktape/ui-react` `CommandLine`): a prompt, the program
 * in teal, flags muted, and a copy icon that turns into a check mark. Static: the page's one code-block script copies
 * it (`code-block-client.ts`), so a page of commands loads no component code.
 */
export function DocsCommand({ command, shell }: Pick<CommandTab, 'command' | 'shell'>) {
  return (
    <div className="docs-code docs-command" data-static-copy data-code={command}>
      <CommandLine command={command} copyTooltip={null} fill label="Copy command" shell={shell} />
    </div>
  );
}

/** The installers, one per operating system. Each installs the build for the machine's processor. */
const SYSTEMS: Record<string, InstallOs> = { macOS: 'macos', Linux: 'linux', Windows: 'windows' };
const SYSTEM_TITLES: Record<InstallOs, string> = {
  macos: 'Apple silicon and Intel Macs: the installer picks the build for the processor',
  linux: 'x64 and ARM64: the installer picks the build for the processor',
  windows: 'PowerShell, x64 and ARM64'
};

/** The reader's last choice of how to run the CLI. Every box that offers that tab opens on it, on any page. */
const STORAGE_KEY = 'stacktape:docs-command';
const CHOICE_EVENT = 'stacktape:docs-command';

const readChoice = () => {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? undefined;
  } catch {
    // Storage can be blocked. The choice is a convenience.
    return undefined;
  }
};

/**
 * One command in several ways (npm, pnpm, bun, an installer per system), switched by the shared tabs in the Console's
 * tape look. The box keeps the height of its tallest command, so switching moves nothing below it. A choice is
 * remembered and followed by every such box; a box of installers alone opens on the reader's system.
 */
export function DocsCommandTabs({ tabs }: { tabs: CommandTab[] }) {
  const [current, setCurrent] = useState(0);
  const panelId = `${useId()}-command`;
  const ref = useRef<HTMLDivElement>(null);
  const hasSystems = tabs.some((tab) => tab.label in SYSTEMS);
  const onlySystems = tabs.every((tab) => tab.label in SYSTEMS);

  useEffect(() => {
    let cancelled = false;
    const follow = (label: string | undefined) => {
      const index = tabs.findIndex((tab) => tab.label === label);
      if (index >= 0) setCurrent(index);
      return index >= 0;
    };
    if (!follow(readChoice()) && onlySystems) {
      void (async () => {
        const platform = await detectInstallPlatform();
        if (!cancelled && platform) follow(tabs.find((tab) => SYSTEMS[tab.label] === platform.os)?.label);
      })();
    }
    const onChoice = (event: Event) => follow((event as CustomEvent<string>).detail);
    window.addEventListener(CHOICE_EVENT, onChoice);
    return () => {
      cancelled = true;
      window.removeEventListener(CHOICE_EVENT, onChoice);
    };
  }, [tabs, onlySystems]);

  const choose = (index: number) => {
    const { label } = tabs[index];
    try {
      localStorage.setItem(STORAGE_KEY, label);
    } catch {
      // See readChoice.
    }
    window.dispatchEvent(new CustomEvent(CHOICE_EVENT, { detail: label }));
    setCurrent(index);
  };

  const tab = tabs[current] ?? tabs[0];
  return (
    <div className="docs-code docs-command" ref={ref}>
      <CommandLine
        command={tab.command}
        copyTooltip={null}
        fill
        header={
          <Tabs
            appearance="segmented"
            ariaLabel="How to run it"
            className="brand-tabs"
            onValueChange={choose}
            size="small"
            // A row of two kinds names the installers, which need no Node.js, so a Windows reader with Node.js does
            // not take the PowerShell installer for the Windows way to run npm.
            tabs={tabs.map(({ label }, index) => ({
              value: index,
              label,
              panelId,
              ...(SYSTEMS[label] && { title: SYSTEM_TITLES[SYSTEMS[label]] }),
              ...(hasSystems && !onlySystems && { group: label in SYSTEMS ? 'Installer' : '' })
            }))}
            value={current}
            width="fit"
          />
        }
        label={`Copy the ${tab.label} command`}
        onCopy={() => trackCopiedCode(tab.command, ref.current)}
        reserve={tabs.filter((other) => other !== tab).map(({ command, shell }) => ({ command, shell }))}
        shell={tab.shell}
        tabPanelId={panelId}
      />
    </div>
  );
}
