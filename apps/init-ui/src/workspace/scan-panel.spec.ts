import { describe, expect, it } from 'bun:test';
import {
  agentActivity,
  agentFileCount,
  filesToShow,
  panelReader,
  scanLine,
  scannedFile,
  scanTitle,
  tokenLabel
} from './scan-panel';

const read = { agentLabel: 'Claude Code', hasAgentRun: true, scannedFiles: 23, agentFiles: 0 };

const opened = (path: string) => ({ kind: 'tool', label: `read_file ${path}` });

describe('who reads the code', () => {
  it('names the agent only once it runs', () => {
    expect(panelReader({ ...read, stage: 'scan', scannedFiles: undefined })).toBe('Stacktape is scanning your code');
    expect(panelReader({ ...read, stage: 'scan' })).toBe('Stacktape scanned 23 files');
    expect(panelReader({ ...read, stage: 'agent' })).toBe('Claude Code is reading your code');
  });

  it('says what came of it, and that an agent which was not needed did not run', () => {
    expect(panelReader({ ...read, stage: 'done', agentFiles: 1 })).toBe('Claude Code read 1 file');
    expect(panelReader({ ...read, stage: 'done' })).toBe('Claude Code filled the gaps');
    expect(scanTitle('agent')).toBe('Finding what your app needs on AWS');
    expect(scanTitle('done')).toBe('Found what your app needs on AWS');
    expect(panelReader({ ...read, stage: 'done', hasAgentRun: false })).toBe("Claude Code wasn't needed");
    expect(panelReader({ ...read, stage: 'done', agentLabel: undefined, hasAgentRun: false })).toBe(
      'Stacktape scanned 23 files without AI'
    );
  });

  it('counts a file the agent opened twice once', () => {
    const searched = { kind: 'tool', label: 'grep process.env' };
    expect(agentFileCount([opened('a.ts'), searched, opened('b.ts'), opened('a.ts')])).toBe(2);
  });
});

describe('how long it takes', () => {
  it('is what Start promised, says when that is broken, and is gone with the analysis', () => {
    const unchanged = 'Your files and AWS account stay unchanged.';
    expect(scanLine(24, { usesAgent: true, isOver: false })).toBe(`This usually takes about 1 min. ${unchanged}`);
    expect(scanLine(72, { usesAgent: true, isOver: false })).toBe(`This is taking longer than usual. ${unchanged}`);
    expect(scanLine(2, { usesAgent: false, isOver: false })).toBe(`This takes a few seconds. ${unchanged}`);
    expect(scanLine(20, { usesAgent: false, isOver: false })).toBe(`This is taking longer than usual. ${unchanged}`);
    expect(scanLine(72, { usesAgent: true, isOver: true })).toBe(unchanged);
  });
});

describe('what is being read', () => {
  it('names the file, and says that the agent gets only the names in an environment file', () => {
    expect(agentActivity('read_file lib/db.ts', 'Codex')).toEqual({ path: 'lib/db.ts' });
    expect(agentActivity('read_file api/.env', 'Codex')).toEqual({ path: 'api/.env', note: 'variable names only' });
    expect(agentActivity('grep process.env', 'Codex')).toEqual({ text: 'Searching for process.env' });
    expect(agentActivity('list_dir .', 'Codex')).toEqual({ text: 'Looking through the project folder' });
    expect(agentActivity(undefined, 'Codex')).toEqual({ text: 'Starting Codex…' });
  });

  it('claims nothing about what the scan takes from an environment file', () => {
    expect(scannedFile('api/.env')).toEqual({ path: 'api/.env' });
  });
});

describe('the files shown of a scan', () => {
  it('shows every file of a small project, each for long enough to be seen', () => {
    expect(filesToShow(['a', 'b'], 2400)).toEqual({ files: ['a', 'b'], eachMs: 420 });
  });

  it('goes through a long list from its first file to its last, in the time there is', () => {
    const paths = Array.from({ length: 90 }, (_, index) => `${index}.ts`);
    const { files, eachMs } = filesToShow(paths, 2400);
    expect([files[0], files.at(-1)]).toEqual(['0.ts', '89.ts']);
    expect(files.length * eachMs).toBeLessThanOrEqual(2401);
    expect(new Set(files).size).toBe(files.length);
    expect(filesToShow(paths, -5).files).toEqual(['89.ts']);
  });
});

describe('tokens', () => {
  it('are rounded to what can be read at a glance', () => {
    expect([850, 12_430, 124_300, 999_700, 1_240_000].map(tokenLabel)).toEqual([
      '850 tokens',
      '12.4k tokens',
      '124k tokens',
      '1M tokens',
      '1.2M tokens'
    ]);
  });
});
