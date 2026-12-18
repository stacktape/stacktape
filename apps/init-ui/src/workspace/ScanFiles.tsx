import { useEffect, useState } from 'react';
import { BiCheck, BiSearch } from 'react-icons/bi';
import type { WizardState } from '../session';
import { useNow } from '../steps/run/use-now';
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

/** True from that moment on. */
const useIsPast = (moment: number): boolean => {
  const [past, setPast] = useState<number | undefined>(undefined);
  const isPast = past === moment || moment <= Date.now();
  useEffect(() => {
    if (isPast) return;
    const timer = setTimeout(() => setPast(moment), moment - Date.now());
    return () => clearTimeout(timer);
  }, [moment, isPast]);
  return isPast;
};

/** One file after another, then the last one. */
const useWalk = (opened: readonly string[] | undefined, isWalking: boolean, until: number): string | undefined => {
  const [walk, setWalk] = useState<{ files: readonly string[]; index: number } | undefined>(undefined);
  useEffect(() => {
    if (!isWalking || opened === undefined || opened.length === 0) return;
    const { files, eachMs } = filesToShow(opened, until - Date.now());
    setWalk({ files, index: 0 });
    const timer = setInterval(
      () =>
        setWalk((current) =>
          current === undefined ? current : { files, index: Math.min(current.index + 1, files.length - 1) }
        ),
      eachMs
    );
    return () => clearInterval(timer);
    // Started once for a run: the list comes whole, and each update from the CLI brings an equal one.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [isWalking, opened?.length, until]);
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

  const now = useNow(isReading && !isStopped);
  const [openedAt] = useState(() => Date.now());
  const [endedAt, setEndedAt] = useState<number | undefined>(undefined);
  if (!isReading && endedAt === undefined) setEndedAt(Date.now());
  const elapsed = ((endedAt ?? now) - (analysisStart(state) || openedAt)) / 1000;
  const seconds = Math.max(0, isReading ? Math.round(elapsed) : Math.max(1, Math.round(elapsed)));
  return { agent, agentRan, lastTool, seconds, stage, toldAt };
};

/** The page's head while the project is read: what for, and how long it takes. */
export function ScanHead(props: ScanProps) {
  const { agent, seconds, stage } = useScan(props);
  return (
    <>
      <h1 className="ws-title">{scanTitle(stage)}</h1>
      <p className="ws-head-line ws-status">
        {scanLine(seconds, { usesAgent: agent !== undefined, isOver: !props.isReading })}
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
  const { agent, agentRan, lastTool, seconds, stage, toldAt } = useScan(props);

  const walked = useWalk(state.scan?.files, stage === 'scan' && !isStopped && !reducedMotion, toldAt);
  const readByAgent =
    stage === 'agent' && lastTool?.startsWith('read_file ') === true ? lastTool.slice('read_file '.length) : undefined;
  const reading = stage === 'scan' ? walked : readByAgent;
  const activity: PanelActivity =
    stage === 'done'
      ? { text: agent !== undefined && !agentRan ? 'Stacktape found everything without AI' : 'Opening Review…' }
      : stage === 'agent'
        ? agentActivity(lastTool, agent?.label ?? '')
        : walked === undefined
          ? { text: 'Opening your project files' }
          : scannedFile(walked);

  const model = agent?.models.find((option) => option.id === state.choice?.modelId)?.label;
  const isAgentShown = stage === 'agent' || (stage === 'done' && agentRan);

  return (
    <div className="ws-scanned">
      <section aria-label="Analysis" className="ws-scan" data-stage={stage}>
        <span aria-hidden className="ws-scan-live">
          {isReading && <span className="ws-pulse" />}
        </span>
        <span aria-hidden className="ws-scan-tile">
          {stage === 'done' ? (
            <BiCheck className="ws-scan-check" size={20} />
          ) : 'path' in activity ? (
            <FileIcon path={activity.path} size={16} />
          ) : (
            <BiSearch size={16} />
          )}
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
          <span className="ws-scan-clock">{clockTime(seconds)}</span>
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
