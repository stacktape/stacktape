import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { BiCheck, BiSearch } from 'react-icons/bi';
import type { WizardState } from '../session';
import { useNow } from '../steps/run/use-now';
import { useIsPast } from '../use-is-past';
import { FileIcon } from './FileIcon';
import type { TreeDirectory } from './file-tree';
import { clockTime } from './scan-activity';
import {
  agentActivity,
  agentFileCount,
  filesToShow,
  panelReader,
  readingTime,
  scanLine,
  scannedFile,
  scanTitle,
  tokenLabel,
  type PanelActivity,
  type ScanStage
} from './scan-panel';
import { TreeWindow } from './TreeWindow';
import './scan-panel.css';

/** When the analysis began, from the CLI's own clock: this is the same computer. */
export const analysisStart = (state: WizardState): number =>
  state.analysisStartedAt === undefined ? Number.NaN : Date.parse(state.analysisStartedAt);

/** The moment the page may stop telling what the scan did. Past at once for a page that opens in a running analysis. */
export const scanToldAt = (state: WizardState): number => (analysisStart(state) || 0) + readingTime().scan;

/** Whether a coding agent ran in this analysis: when the scan finds everything, the CLI leaves a note instead. */
export const hasAgentRun = (state: WizardState): boolean =>
  state.choice !== undefined && state.choice.agentId !== 'none' && !state.timeline.some(({ kind }) => kind === 'note');

/** One file after another, then the last one. */
const useWalk = (opened: readonly string[] | undefined, isWalking: boolean, until: number): string | undefined => {
  const [walk, setWalk] = useState<{ files: readonly string[]; index: number } | undefined>(undefined);
  // Started once for a run: the list comes whole, and each update from the CLI brings an equal one.
  const openedCount = opened?.length ?? 0;
  const planWalk = useEffectEvent((ending: number) => filesToShow(opened ?? [], ending - Date.now()));
  useEffect(() => {
    if (!isWalking || openedCount === 0) return;
    const { files, eachMs } = planWalk(until);
    const first = setTimeout(() => setWalk({ files, index: 0 }), 0);
    const timer = setInterval(
      () =>
        setWalk((current) =>
          current === undefined ? current : { files, index: Math.min(current.index + 1, files.length - 1) }
        ),
      eachMs
    );
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [isWalking, openedCount, until]);
  return walk?.files[walk.index];
};

type ScanProps = {
  state: WizardState;
  /** The analysis runs. Otherwise its result is here, and the page is still telling it. */
  isReading: boolean;
  /** The CLI has stopped: nothing goes on. */
  isStopped: boolean;
  reducedMotion: boolean;
};

/** Where the analysis is, who does it, and for how long. The clock stops with the analysis, not with the telling. */
const useScan = ({ state, isReading, isStopped, reducedMotion }: ScanProps) => {
  const agent = state.agents?.find((option) => option.id === state.choice?.agentId && option.id !== 'none');
  const toldAt = scanToldAt(state);
  const isTold = useIsPast(toldAt) || reducedMotion;
  const lastTool = state.timeline.findLast((entry) => entry.kind === 'tool')?.label;
  // The scan's own findings are sent while the agent works on the rest, so they mean that it runs.
  const isAgentRunning = agent !== undefined && (state.draft !== undefined || lastTool !== undefined);
  const agentRan = agent !== undefined && hasAgentRun(state);
  const stage: ScanStage = isReading
    ? isAgentRunning && isTold
      ? 'agent'
      : 'scan'
    : isTold || agentRan
      ? 'done'
      : 'scan';

  const [openedAt] = useState(() => Date.now());
  const clock = { startedAt: analysisStart(state) || openedAt, isReading, isStopped };
  return { agent, agentRan, clock, lastTool, stage, toldAt };
};

type ClockProps = {
  startedAt: number;
  isReading: boolean;
  isStopped: boolean;
  /** What the clock's whole seconds read as. */
  children: (seconds: number) => ReactNode;
};

/** The seconds the analysis has taken: running while it does, stopped at the moment the page learns it ended. */
function Clock(props: ClockProps) {
  return props.isReading ? <RunningClock {...props} /> : <EndedClock {...props} />;
}

function RunningClock({ startedAt, isStopped, children }: ClockProps) {
  const now = useNow(!isStopped);
  return children(Math.max(0, Math.round((now - startedAt) / 1000)));
}

/** Made as the analysis ends, so the moment it is made is the end. */
function EndedClock({ startedAt, children }: ClockProps) {
  const [endedAt] = useState(() => Date.now());
  return children(Math.max(0, Math.max(1, Math.round((endedAt - startedAt) / 1000))));
}

/** The page's head while the project is read: what for, and how long it takes. */
export function ScanHead(props: ScanProps) {
  const { agent, clock, stage } = useScan(props);
  return (
    <>
      <h1 className="ws-title">{scanTitle(stage)}</h1>
      <p className="ws-head-line ws-status">
        <Clock {...clock}>
          {(seconds) => scanLine(seconds, { usesAgent: agent !== undefined, isOver: !props.isReading })}
        </Clock>
      </p>
    </>
  );
}

/**
 * The project's file tree while it is read, under a line of the resource list that says who reads it, which file, for
 * how long and at what cost. The line is the files' own head, in the columns the resources above it have.
 */
export function ScanFiles({ tree, ...props }: ScanProps & { tree: TreeDirectory | undefined }) {
  const { state, isReading, isStopped, reducedMotion } = props;
  const { agent, agentRan, clock, lastTool, stage, toldAt } = useScan(props);

  const walked = useWalk(state.scan?.files, stage === 'scan' && !isStopped && !reducedMotion, toldAt);
  const reading = stage === 'scan' ? walked : readByAgentOf(stage, lastTool);
  const activity = scanActivity({ stage, agentLabel: agent?.label, agentRan, lastTool, walked });

  const model = agent?.models.find((option) => option.id === state.choice?.modelId)?.label;
  const isAgentShown = stage === 'agent' || (stage === 'done' && agentRan);

  return (
    <div className="ws-scanned">
      <section aria-label="Analysis" className="ws-scan" data-stage={stage}>
        <span aria-hidden className="ws-scan-live">
          {isReading && <span className="ws-pulse" />}
        </span>
        <span aria-hidden className="ws-scan-tile">
          <ScanTile activity={activity} stage={stage} />
        </span>
        <div className="ws-scan-text">
          <p className="ws-scan-reader">
            <strong aria-live="polite">
              {panelReader({
                stage,
                agentLabel: agent?.label,
                hasAgentRun: agentRan,
                scannedFiles: state.scan?.fileCount,
                agentFiles: agentFileCount(state.timeline)
              })}
            </strong>
            {isAgentShown && model !== undefined && <span className="ws-scan-model">{model}</span>}
          </p>
          <Activity activity={activity} />
        </div>
        <div className="ws-scan-spent">
          <span className="ws-scan-clock">
            <Clock {...clock}>{clockTime}</Clock>
          </span>
          {isAgentShown && state.analysisTokens !== undefined && (
            <span
              className="ws-scan-tokens"
              title="New tokens the model read or wrote. What it reads again from its cache isn't counted."
            >
              {tokenLabel(state.analysisTokens)}
            </span>
          )}
        </div>
      </section>
      <TreeWindow
        isAgentReading={stage === 'agent'}
        isScanning={stage !== 'done'}
        reading={reading}
        reducedMotion={reducedMotion}
        tree={tree}
      />
    </div>
  );
}

/** The file the agent opened last, while it reads. */
const readByAgentOf = (stage: ScanStage, lastTool: string | undefined) =>
  stage === 'agent' && lastTool?.startsWith('read_file ') === true ? lastTool.slice('read_file '.length) : undefined;

/** What the line under the reader says: the file read now, or what goes on. */
const scanActivity = ({
  stage,
  agentLabel,
  agentRan,
  lastTool,
  walked
}: {
  stage: ScanStage;
  agentLabel: string | undefined;
  agentRan: boolean;
  lastTool: string | undefined;
  walked: string | undefined;
}): PanelActivity =>
  stage === 'done'
    ? { text: agentLabel !== undefined && !agentRan ? 'Stacktape found everything without AI' : 'Opening Review…' }
    : stage === 'agent'
      ? agentActivity(lastTool, agentLabel ?? '')
      : walked === undefined
        ? { text: 'Opening your project files' }
        : scannedFile(walked);

/** The tile before the line: a check once it is done, the file's icon while one is read, else a search. */
function ScanTile({ stage, activity }: { stage: ScanStage; activity: PanelActivity }) {
  if (stage === 'done') return <BiCheck className="ws-scan-check" size={20} />;
  return 'path' in activity ? <FileIcon path={activity.path} size={16} /> : <BiSearch size={16} />;
}

/** The file being read, its name whole however long its folder is. */
function Activity({ activity }: { activity: PanelActivity }) {
  if ('text' in activity) return <span className="ws-scan-file">{activity.text}</span>;
  const { path, note } = activity;
  const nameAt = path.lastIndexOf('/') + 1;
  return (
    <span className="ws-scan-file" title={path}>
      <span className="ws-scan-path">
        {nameAt > 0 && <span className="ws-scan-folder">{path.slice(0, nameAt)}</span>}
        <span className="ws-scan-name">{path.slice(nameAt)}</span>
      </span>
      {note !== undefined && <span className="ws-scan-note">{note}</span>}
    </span>
  );
}
