import { Button } from '@stacktape/ui-react/button';
import { Tabs } from '@stacktape/ui-react/tabs';
import { useState } from 'react';
import { BiFolder, BiSearchAlt } from 'react-icons/bi';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { Row } from '../components/RowList';
import { cli } from '../deploy-commands';
import type { WizardState } from '../session';

/** Starter projects people most often want, by the ids `stacktape init --starterId` takes. */
const STARTERS = [
  {
    id: 'fullstack-nextjs-drizzle',
    name: 'Next.js',
    text: 'Full-stack Next.js app with a Postgres database and Drizzle'
  },
  { id: 'expressjs-api-postgres', name: 'Express', text: 'TypeScript REST API with a Postgres database and Prisma' },
  { id: 'fastapi-api-postgres', name: 'FastAPI', text: 'Python REST API with a Postgres database' },
  { id: 'gin-api-postgres', name: 'Go (Gin)', text: 'Go REST API with a Postgres database' }
] as const;

type StarterId = (typeof STARTERS)[number]['id'];

/**
 * The analysis found nothing to run here. Not a dead end: the app may be one folder down, or there is no app yet and a
 * starter project gets one deployed.
 */
export function EmptyStep({
  state,
  busy,
  onAnalyzeWithAgent,
  onOpenFolder
}: {
  state: WizardState;
  busy: string | undefined;
  onAnalyzeWithAgent: (agentId: string) => void;
  onOpenFolder: (folder: string) => void;
}) {
  const nearby = state.nearbyApps ?? [];
  const usedAgent = state.choice !== undefined && state.choice.agentId !== 'none';
  const agent = (state.agents ?? []).find((option) => option.id !== 'none' && option.installed !== false);
  const [starterId, setStarterId] = useState<StarterId>(STARTERS[0].id);
  const starter = STARTERS.find((entry) => entry.id === starterId) ?? STARTERS[0];

  const kinds = state.nearbyAppKinds ?? {};

  return (
    <div className="w-enter">
      <header className="w-hero">
        <h1 className="w-title">No app found in this folder</h1>
        {state.repositoryPath !== undefined && <p className="w-hero-path">{state.repositoryPath}</p>}
        <p className="w-lede">Stacktape didn&apos;t find a server, worker, function, or website here.</p>
      </header>

      {nearby.length > 0 && (
        <section className="w-section">
          <h2 className="w-section-title">
            {nearby.length === 1 ? 'Is this the app you want to deploy?' : 'Choose the app you want to deploy'}
          </h2>
          <ul className="w-card w-next">
            {nearby.map((folder) => (
              <Row
                action={
                  <Button
                    aria-label={`Use ${folder}`}
                    disabled={busy !== undefined && busy !== `open:${folder}`}
                    isLoading={busy === `open:${folder}`}
                    onClick={() => onOpenFolder(folder)}
                    variant={nearby.length === 1 ? 'primary' : 'secondary'}
                  >
                    Use folder
                  </Button>
                }
                icon={<BiFolder size={17} />}
                key={folder}
                title={
                  <span className="w-candidate">
                    <span className="w-mono">{folder}/</span>
                    {kinds[folder] !== undefined && <span className="w-candidate-kind">{kinds[folder]}</span>}
                  </span>
                }
              />
            ))}
          </ul>
        </section>
      )}

      {!usedAgent && agent !== undefined && (
        <section className="w-section">
          <ul className="w-card w-next">
            <Row
              action={
                <Button isLoading={busy === 'start'} onClick={() => onAnalyzeWithAgent(agent.id)} variant="secondary">
                  Analyze again
                </Button>
              }
              description={`Only manifests and config files were read. ${agent.label} reads source code too.`}
              icon={<BiSearchAlt size={17} />}
              title={`Analyze again with ${agent.label}`}
            />
          </ul>
        </section>
      )}

      <section className="w-section w-starters">
        <h2 className="w-section-title">
          {nearby.length > 0 || (!usedAgent && agent !== undefined) ? 'Or try' : 'Try'} a starter app
        </h2>
        <p className="w-section-lede">
          Run a command in your terminal. It creates the app in a new or empty folder without deploying.
        </p>
        <div className="w-starter">
          <Tabs
            appearance="segmented"
            ariaLabel="Starter apps"
            onValueChange={setStarterId}
            tabs={STARTERS.map((entry) => ({ value: entry.id, label: entry.name }))}
            value={starterId}
            width="fit"
          />
          <p className="w-starter-text">{starter.text}</p>
          <CommandLine command={cli(`init --starterId ${starter.id}`)} fill label="Copy command" />
        </div>
      </section>
    </div>
  );
}
