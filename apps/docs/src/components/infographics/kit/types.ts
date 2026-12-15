/** One line a terminal prints. `end` is set to the right of the line, such as a time. */
export type TerminalLine = {
  text: string;
  end?: string;
  tone?: 'default' | 'ok' | 'run' | 'quiet' | 'on' | 'error';
};

/** A status in the Console's words and colours: `ok` is done or healthy, `busy` in progress, `off` asleep or gone. */
export type StatusTone = 'ok' | 'busy' | 'warn' | 'error' | 'off';

export type Status = { tone: StatusTone; text: string };

/**
 * One row of a list: a resource, a stage, a deployment, a finding. `name` leads (mono when it is a name from the
 * config), `detail` sits under it, `value` and `status` on the right. `icon` is a Stacktape resource type, drawn with
 * the Console's resource icon.
 */
export type Row = {
  name: string;
  mono?: boolean;
  detail?: string;
  icon?: string;
  value?: string;
  status?: Status;
  /** The row the picture is about: teal value, brighter name. */
  on?: boolean;
  /** A row that matters less: everything in it steps back. */
  quiet?: boolean;
};

/** One line of a file: `add` and `del` for a diff, `on` for the line the picture is about. */
export type DiffLine = { text: string; kind?: 'add' | 'del' | 'on' | 'same' };
