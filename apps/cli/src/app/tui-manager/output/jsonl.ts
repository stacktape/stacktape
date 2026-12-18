import stripAnsi from 'strip-ansi';
import type {
  JsonlData,
  JsonlEvent,
  JsonlEventEvent,
  JsonlLogEvent,
  JsonlOutputEvent,
  JsonlPhaseEvent,
  JsonlPlanEvent,
  JsonlResourceEvent,
  JsonlResultEvent,
  JsonlStackEvent
} from './jsonl-types';

const serializeJsonlEvent = (event: JsonlEvent): string => JSON.stringify(event);

const now = () => new Date().toISOString();

class JsonlEmitter {
  private resultEmitted = false;
  private lastEventKey: string | null = null;
  private lastEventAt = 0;
  private recentLogKeys = new Map<string, number>();
  private lastStructuredDetailByOperation = new Map<string, string>();

  private getOperationKey({ phase, eventType, instanceId }: { phase: string; eventType: string; instanceId?: string }) {
    return `${phase}|${eventType}|${instanceId || ''}`;
  }

  /** Two events are duplicates when everything but the timestamp matches. */
  private getEventDedupeKey(record: Omit<JsonlEventEvent, 'ts'>) {
    return JSON.stringify(record);
  }

  private sanitizeData(data: Record<string, unknown> | undefined, maxSize: number): JsonlData | undefined {
    if (!data) return undefined;

    try {
      const serialized = JSON.stringify(data);
      if (serialized.length <= maxSize) {
        return data;
      }

      return {
        truncated: true,
        reason: 'data_too_large',
        keys: Object.keys(data),
        size: serialized.length
      };
    } catch {
      return {
        truncated: true,
        reason: 'data_unserializable'
      };
    }
  }

  reset() {
    this.resultEmitted = false;
    this.lastEventKey = null;
    this.lastEventAt = 0;
    this.recentLogKeys.clear();
    this.lastStructuredDetailByOperation.clear();
  }

  emitEvent({ stdout = true, ...event }: Omit<JsonlEventEvent, 'ts'> & { stdout?: boolean }): string | undefined {
    const { phase, eventType, status, instanceId, detail } = event;
    const cleanMessage = stripAnsi(event.message);
    const operationKey = this.getOperationKey({ phase, eventType, instanceId });
    const eventKey = this.getEventDedupeKey({ ...event, message: cleanMessage });
    const nowMs = Date.now();

    if (detail?.kind === 'cloudformation-progress') {
      const structuredKey = JSON.stringify({ status, message: cleanMessage, detail });
      if (this.lastStructuredDetailByOperation.get(operationKey) === structuredKey) {
        return undefined;
      }
      this.lastStructuredDetailByOperation.set(operationKey, structuredKey);
    }

    if (status === 'completed') {
      this.lastStructuredDetailByOperation.delete(operationKey);
    }

    if (eventKey === this.lastEventKey && nowMs - this.lastEventAt < 800) {
      return undefined;
    }
    this.lastEventKey = eventKey;
    this.lastEventAt = nowMs;

    const payload: JsonlEventEvent = {
      type: 'event',
      ts: now(),
      phase,
      eventType,
      status,
      message: cleanMessage,
      ...(instanceId ? { instanceId } : {}),
      ...(event.parentEventType ? { parentEventType: event.parentEventType } : {}),
      ...(event.parentInstanceId ? { parentInstanceId: event.parentInstanceId } : {}),
      ...(detail ? { detail } : {}),
      ...(event.id ? { id: event.id } : {}),
      ...(event.parentId ? { parentId: event.parentId } : {}),
      ...(event.subject ? { subject: event.subject } : {}),
      ...(event.progress ? { progress: event.progress } : {}),
      ...(event.result ? { result: event.result } : {}),
      ...(event.outcome ? { outcome: event.outcome } : {}),
      ...(event.error ? { error: stripAnsi(event.error) } : {})
    };
    return this.write(payload, { stdout });
  }

  /** Plan, phase, stack and resource records: structured state, never deduplicated. */
  emitStructured({
    stdout = true,
    ...record
  }: (
    | Omit<JsonlPlanEvent, 'ts'>
    | Omit<JsonlPhaseEvent, 'ts'>
    | Omit<JsonlStackEvent, 'ts'>
    | Omit<JsonlResourceEvent, 'ts'>
  ) & { stdout?: boolean }): string {
    const { type, ...fields } = record;
    if ('title' in fields) fields.title = stripAnsi(fields.title);
    if ('message' in fields && fields.message !== undefined) fields.message = stripAnsi(fields.message);
    return this.write({ type, ts: now(), ...fields } as JsonlEvent, { stdout });
  }

  emitLog({
    level,
    source,
    message,
    data,
    stdout = true
  }: {
    level: 'info' | 'warn' | 'error';
    source: string;
    message: string;
    data?: Record<string, unknown>;
    stdout?: boolean;
  }): string | undefined {
    const cleanMessage = stripAnsi(message);
    const logKey = `${level}|${source}|${cleanMessage}`;
    const nowMs = Date.now();
    const lastSeenAt = this.recentLogKeys.get(logKey);
    if (lastSeenAt !== undefined && nowMs - lastSeenAt < 2000) {
      return undefined;
    }
    this.recentLogKeys.set(logKey, nowMs);

    if (this.recentLogKeys.size > 500) {
      for (const [key, ts] of this.recentLogKeys) {
        if (nowMs - ts > 5000) {
          this.recentLogKeys.delete(key);
        }
      }
    }

    // Log events carry incidental data; 8KB is enough for hints, metadata, etc.
    const safeData = this.sanitizeData(data, 8_000);
    const payload: JsonlLogEvent = {
      type: 'log',
      ts: now(),
      level,
      source,
      message: cleanMessage,
      ...(safeData ? { data: safeData } : {})
    };
    return this.write(payload, { stdout });
  }

  emitOutput({ stdout = true, ...record }: Omit<JsonlOutputEvent, 'ts'> & { stdout?: boolean }): string | undefined {
    const cleaned = record.lines.map((l) => stripAnsi(l)).filter((l) => l.trim());
    if (!cleaned.length) return undefined;

    const payload: JsonlOutputEvent = {
      type: 'output',
      ts: now(),
      ...(record.stream ? { stream: record.stream } : {}),
      ...(record.eventType ? { eventType: record.eventType } : {}),
      ...(record.instanceId ? { instanceId: record.instanceId } : {}),
      ...(record.parentEventType ? { parentEventType: record.parentEventType } : {}),
      ...(record.parentInstanceId ? { parentInstanceId: record.parentInstanceId } : {}),
      ...(record.id ? { id: record.id } : {}),
      lines: cleaned
    };
    return this.write(payload, { stdout });
  }

  emitResult({
    ok,
    code,
    message,
    data,
    stdout = true
  }: {
    ok: boolean;
    code: string;
    message: string;
    data?: Record<string, unknown>;
    stdout?: boolean;
  }): string | undefined {
    if (this.resultEmitted) return undefined;
    this.resultEmitted = true;
    // Result events are the final payload — they contain critical data like
    // deployed resource URLs, stack info, CF templates, etc. Use a generous
    // limit so real-world deploy results are not truncated.
    const safeData = this.sanitizeData(data, 512_000);

    const payload: JsonlResultEvent = {
      ts: now(),
      type: 'result',
      ok,
      code,
      message: stripAnsi(message),
      ...(safeData ? { data: safeData } : {})
    };
    return this.write(payload, { stdout });
  }

  private write(payload: JsonlEvent, { stdout = true }: { stdout?: boolean } = {}): string {
    const serialized = serializeJsonlEvent(payload);
    if (stdout) {
      process.stdout.write(`${serialized}\n`);
    }
    return serialized;
  }
}

export const jsonlEmitter = new JsonlEmitter();
