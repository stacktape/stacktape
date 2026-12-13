/** An environment file: the analysis gets the names of the variables in it, never their values (`file-access.ts`). */
export const isEnvironmentFile = (path: string): boolean =>
  /^(\.env(\..+)?|\.envrc|.+\.env)$/i.test(path.slice(path.lastIndexOf('/') + 1));

/**
 * What the agent is doing right now, said the way a person would, for the repair steps of a failed deploy: "is reading
 * lib/db/drizzle.ts", "is searching the code for process.env". The label is `<tool> <path or pattern>`, as the agent
 * transport records it; the tool names are ours (the init MCP tools), not words a developer knows.
 */
export const scanActivity = (label: string): { text: string; subject?: string } => {
  const space = label.indexOf(' ');
  const tool = space < 0 ? label : label.slice(0, space);
  const subject = space < 0 ? '' : label.slice(space + 1);
  switch (tool) {
    case 'read_file':
      // An environment file gives the agent the names of its variables, never their values.
      return { text: isEnvironmentFile(subject) ? 'is reading only names in' : 'is reading', subject };
    case 'list_dir':
      return { text: 'is listing', subject: subject === '.' ? 'the project folder' : `${subject}/` };
    case 'glob':
      return { text: 'is looking for', subject };
    case 'grep':
      return { text: 'is searching the code for', subject };
    case 'get_project_brief':
      return { text: 'is checking the project layout' };
    case 'submit_facts':
      return { text: 'is finishing the analysis' };
    default:
      return { text: 'is reading the project' };
  }
};

/** How long reading with a coding agent usually takes, as Start promises it. */
const USUAL_SECONDS = 60;
export const USUAL_TIME = 'about 1 min';

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** Whether the analysis takes longer than Start said it would. Without an agent it is done in seconds. */
export const isOverdue = (seconds: number): boolean => seconds > USUAL_SECONDS;

/** "0:20 of about 1 min", then "1:12, longer than usual". */
export const scanTime = (seconds: number, usesAgent: boolean): string =>
  !usesAgent
    ? clock(seconds)
    : isOverdue(seconds)
      ? `${clock(seconds)}, longer than usual`
      : `${clock(seconds)} of ${USUAL_TIME}`;
