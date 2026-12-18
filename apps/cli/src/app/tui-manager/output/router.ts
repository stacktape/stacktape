import { logCollectorStream } from '@utils/log-collector';
import { jsonlEmitter } from './jsonl';
import type { JsonlLevel } from './jsonl-types';
import type { OutputMode } from './mode';
import { plainEmitter } from './plain';
import type { OutputRecord } from './record';

type OutputSink = {
  emit: (record: OutputRecord) => void;
  reset?: () => void;
};

const createJsonlSink = ({ stdout }: { stdout: boolean }): OutputSink => {
  return {
    reset: () => jsonlEmitter.reset(),
    emit: (record) => {
      let serialized: string | undefined;
      if (record.type === 'event') {
        serialized = jsonlEmitter.emitEvent({ ...record, stdout });
      } else if (record.type === 'log') {
        serialized = jsonlEmitter.emitLog({ ...record, stdout });
      } else if (record.type === 'output') {
        serialized = jsonlEmitter.emitOutput({ ...record, stdout });
      } else if (record.type === 'result') {
        serialized = jsonlEmitter.emitResult({ ...record, stdout });
      } else if (
        record.type === 'plan' ||
        record.type === 'phase' ||
        record.type === 'stack' ||
        record.type === 'resource'
      ) {
        // Only on the --agent stdout. The collected stack operation log is the Console's deployment log, which shows
        // every record it does not know as raw text; these types stay out of it until the Console reads them.
        if (stdout) jsonlEmitter.emitStructured({ ...record, stdout });
        return;
      }

      if (serialized) {
        logCollectorStream.write(serialized);
      }
    }
  };
};

const createPlainSink = (): OutputSink => {
  return {
    reset: () => plainEmitter.reset(),
    emit: (record) => {
      if (record.type === 'progress') {
        plainEmitter.emitProgress({ phase: record.phase, message: record.message });
        return;
      }
      if (record.type === 'event') {
        const message = record.instanceId ? `${record.message} (${record.instanceId})` : record.message;
        plainEmitter.emitProgress({ phase: record.phase, message });
        return;
      }
      if (record.type === 'log') {
        if (record.source === 'console') {
          return;
        }
        plainEmitter.emitLog({ level: record.level, message: record.message });
        return;
      }
      if (record.type === 'output') {
        for (const line of record.lines) {
          if (line.trim()) plainEmitter.emitOutputLine(line);
        }
        return;
      }
      if (record.type === 'result') {
        plainEmitter.emitResult(record);
      }
    }
  };
};

const getSinksForMode = (mode: OutputMode): OutputSink[] => {
  const sinks: OutputSink[] = [createJsonlSink({ stdout: mode === 'jsonl' })];
  if (mode === 'plain') {
    sinks.push(createPlainSink());
  }
  return sinks;
};

/** Progress records, which `--quiet` drops. */
const QUIET_DROPPED = new Set<OutputRecord['type']>(['event', 'progress', 'plan', 'phase', 'stack', 'resource']);

export class OutputRouter {
  private sinks: OutputSink[];

  private quiet = false;

  constructor(mode: OutputMode) {
    this.sinks = getSinksForMode(mode);
  }

  /** `--quiet` drops progress records only; command data, warnings, errors and results still reach every sink. */
  setQuiet(quiet: boolean) {
    this.quiet = quiet;
  }

  reconfigure(mode: OutputMode) {
    this.sinks = getSinksForMode(mode);
  }

  reset() {
    for (const sink of this.sinks) {
      sink.reset?.();
    }
  }

  emit(record: OutputRecord) {
    if (this.quiet && QUIET_DROPPED.has(record.type)) return;
    for (const sink of this.sinks) {
      sink.emit(record);
    }
  }

  emitCollectorLog({
    level,
    source,
    message,
    data
  }: {
    level: JsonlLevel;
    source: string;
    message: string;
    data?: Record<string, unknown>;
  }) {
    const serialized = jsonlEmitter.emitLog({ level, source, message, data, stdout: false });
    if (serialized) {
      logCollectorStream.write(serialized);
    }
  }
}
