import type {
  JsonlEventEvent,
  JsonlLevel,
  JsonlOutputEvent,
  JsonlPhaseEvent,
  JsonlPlanEvent,
  JsonlResourceEvent,
  JsonlStackEvent
} from './jsonl-types';

/** A wire record before the emitter stamps it. */
type Unstamped<Event> = Omit<Event, 'ts'>;

type OutputLogRecord = {
  type: 'log';
  level: JsonlLevel;
  source: string;
  message: string;
  data?: Record<string, unknown>;
};

type OutputProgressRecord = {
  type: 'progress';
  phase: string;
  message: string;
};

type OutputResultRecord = {
  type: 'result';
  ok: boolean;
  code: string;
  message: string;
  data?: Record<string, unknown>;
};

export type OutputRecord =
  | OutputLogRecord
  | Unstamped<JsonlEventEvent>
  | OutputProgressRecord
  | Unstamped<JsonlOutputEvent>
  | OutputResultRecord
  | Unstamped<JsonlPlanEvent>
  | Unstamped<JsonlPhaseEvent>
  | Unstamped<JsonlStackEvent>
  | Unstamped<JsonlResourceEvent>;
