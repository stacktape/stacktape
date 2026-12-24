import type { Readable } from 'node:stream';
import { Buffer } from 'node:buffer';
import { homedir } from 'node:os';
import { join } from 'node:path';
import get from 'lodash/get';

export const isPromise = (obj: unknown): obj is PromiseLike<unknown> => {
  return (
    !!obj && (typeof obj === 'object' || typeof obj === 'function') && 'then' in obj && typeof obj.then === 'function'
  );
};

export const getHomeDir = (): string => {
  const env = process.env;
  const home = env.HOME || env.USERPROFILE || (env.HOMEPATH ? (env.HOMEDRIVE || 'C:/') + env.HOMEPATH : null);
  if (home) {
    return home;
  }
  return homedir();
};

export const isNonNullObject = (obj: unknown): obj is object => {
  return obj !== null && typeof obj === 'object';
};

/**
 * The value under `keys` in an untyped value (a template, a parsed file, an AWS document), or `undefined` where the path
 * leaves objects. `valueAtPath(resource, 'Properties', 'ApiId', 'Ref')` reads `resource?.Properties?.ApiId?.Ref`.
 */
export const valueAtPath = (value: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>((current, key) => (isNonNullObject(current) ? Reflect.get(current, key) : undefined), value);

export const wait = (ms: number) => {
  return new Promise((resolve) => setTimeout(resolve, ms));
};

/**
 * `work`, or a rejection with `message` after `ms`, when `onTimeout` also runs (to abort the work). The timer does not
 * keep the process alive.
 */
export const withTimeout = <T>(work: Promise<T>, ms: number, message: string, onTimeout?: () => void): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Settled first, so the work's own rejection from `onTimeout` (an abort) does not win the race.
      reject(new Error(message));
      onTimeout?.();
    }, ms);
    timer.unref?.();
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
};

export const stringMatchesGlob = (testedString: string, globPattern: string): boolean => {
  // Loaded on first use: every command loads this module, and only file filters match globs.
  const { isMatch }: typeof import('micromatch') = require('micromatch');
  return isMatch(testedString, globPattern, { windows: true });
};

/**
 * A value as text for people to read: an object or a list as JSON rather than "[object Object]", a date and anything
 * else as `String()` gives it.
 */
export const valueText = (value: unknown) =>
  typeof value === 'object' && value !== null && !(value instanceof Date) ? JSON.stringify(value) : String(value);

/** Orders strings by their UTF-16 code units, as `sort()` without a compare function does. */
export const compareCodeUnits = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

export const sortObjectKeys = (obj) =>
  Object.fromEntries(Object.entries(obj).sort(([left], [right]) => compareCodeUnits(left, right)));

export const areStringArraysContentsEqual = (arr1: string[] | undefined, arr2: string[] | undefined) => {
  if (!arr1 || !arr2 || arr1.length !== arr2.length) {
    return false;
  }
  arr1.sort();
  arr2.sort();
  for (const [index, element] of arr1.entries()) {
    if (element !== arr2[index]) {
      return false;
    }
  }
  return true;
};

export const isJson = (item: unknown) => {
  const stringifiedItem = typeof item !== 'string' ? JSON.stringify(item) : item;
  let parsedItem: unknown;
  try {
    parsedItem = JSON.parse(stringifiedItem);
  } catch {
    return false;
  }

  if (typeof parsedItem === 'object' && item !== null) {
    return true;
  }

  return false;
};

export const isSmallAlphanumericDashCase = (str: string) => /^[a-z0-9-]+$/.test(str);

export const isValidJson = (item: string | Record<string, unknown>) => {
  if (typeof item === 'string') {
    try {
      JSON.parse(item);
    } catch {
      return false;
    }
    return true;
  }
  if (typeof item === 'object') {
    return true;
  }
  return false;
};

/** A deep copy through JSON: values JSON cannot hold, such as `undefined` and functions, are left out. */
export const serialize = <Value>(item: Value): Value => JSON.parse(JSON.stringify(item));

export const getUniqueDuplicates = <Item>(array: Item[]): Item[] => {
  return Array.from(new Set(array.filter((item, index) => array.indexOf(item) !== index)));
};

export const hasDuplicates = (array: unknown[]): boolean => {
  return array.length !== new Set(array).size;
};

export const processAllNodes = async (
  node: unknown,
  processFunction: (node: unknown) => any,
  { processNonPrimitiveValues }: { processNonPrimitiveValues: boolean } = { processNonPrimitiveValues: false }
) => {
  if (node === null) {
    return processFunction(node);
  }
  if (Array.isArray(node)) {
    if (processNonPrimitiveValues) {
      processFunction(node);
    }
    return Promise.all(
      node.map((nodeValue) => processAllNodes(nodeValue, processFunction, { processNonPrimitiveValues }))
    );
  }
  if (typeof node === 'object') {
    const res = {};
    if (processNonPrimitiveValues) {
      processFunction(node);
    }
    await Promise.all(
      Object.entries(node).map(async ([prop, nodeValue]) => {
        res[prop] = await processAllNodes(nodeValue, processFunction, { processNonPrimitiveValues });
      })
    );
    return res;
  }
  return processFunction(node);
};

export const processAllNodesSync = (node: unknown, processFunction: (node: unknown) => any) => {
  if (node === null) {
    return processFunction(node);
  }
  if (Array.isArray(node)) {
    return node.map((nodeValue) => processAllNodesSync(nodeValue, processFunction));
  }
  if (typeof node === 'object') {
    const res = {};
    Object.entries(node).forEach(([prop, nodeValue]) => {
      res[prop] = processAllNodesSync(nodeValue, processFunction);
    });

    return res;
  }
  return processFunction(node);
};

export const traverseToMaximalExtent = (
  objectToTraverse: unknown,
  pathToProp: string
): { resultValue: unknown; validPath: string; restPath: string } => {
  const restPath = pathToProp.split('.');
  if (!restPath.length) {
    return {
      resultValue: objectToTraverse,
      validPath: '',
      restPath: ''
    };
  }
  let value = get(objectToTraverse, restPath[0]);
  // Empty when not even the first key resolves. Its users only test whether it is empty.
  let validPath = '';
  if (value !== undefined) {
    validPath = restPath[0];
    restPath.shift();
  }

  while (value !== undefined && restPath.length) {
    const potentialValue = get(objectToTraverse, `${validPath}.${restPath[0]}`);
    if (potentialValue === undefined) {
      break;
    }
    value = potentialValue;
    validPath = `${validPath}.${restPath.shift()}`;
  }

  return {
    resultValue: value,
    validPath,
    restPath: restPath.join('.')
  };
};

export const isAlphanumeric = (str: string) => /^[a-z0-9]+$/i.test(str);

export const definedValueOr = <Value, Default>(val: Value | undefined, defaultValue: Default): Value | Default =>
  val !== undefined ? val : defaultValue;

export const processConcurrently = (jobs: (() => Promise<unknown>)[], concurrencyLimit: number) => {
  return new Promise((resolve, reject) => {
    let isErrored = false;
    let resolvedPromises = 0;
    let lastStartedIndex = 0;
    let currentlyRunning = 0;
    const processJob = (job) => {
      currentlyRunning++;
      lastStartedIndex++;
      const result = job();
      Promise.resolve(result)
        .then(() => {
          resolvedPromises++;
          currentlyRunning--;
          // Use setImmediate to yield to event loop after each job completes
          // This allows UI updates and prevents event loop starvation
          setImmediate(checkJobs);
        })
        .catch((err) => {
          if (interval) {
            clearInterval(interval);
          }
          if (!isErrored) {
            return reject(err instanceof Error ? err : new Error(String(err)));
          }
          isErrored = true;
        });
    };

    let interval: NodeJS.Timeout;
    const checkJobs = () => {
      if (resolvedPromises === jobs.length) {
        if (interval) {
          clearInterval(interval);
        }
        return resolve(true);
      }
      let shouldCheckNextJob = true;
      while (shouldCheckNextJob) {
        const newJob = jobs[lastStartedIndex];
        if (newJob && currentlyRunning < concurrencyLimit) {
          processJob(newJob);
        } else {
          shouldCheckNextJob = false;
        }
      }
    };
    checkJobs();
    // Check more frequently (every 10ms) to ensure UI responsiveness
    interval = setInterval(checkJobs, 10);
  });
};

const streamToBuffer = (stream: Readable): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    stream.on('error', (err) => reject(err));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
  });
};

export const streamToString = async (stream: Readable): Promise<string> => {
  return streamToBuffer(stream).then((buffer) => buffer.toString('utf-8'));
};

export const transformToCidr = ({ cidrOrIp }: { cidrOrIp: string }) => {
  if (cidrOrIp.includes('/')) {
    return cidrOrIp;
  }
  return `${cidrOrIp}/32`;
};

export const getByteSize = (size: number, unit: 'MB' | 'KB', decimals = 2) => {
  let res: number;
  if (unit === 'MB') {
    res = size / 1024 / 1024;
  } else {
    res = size / 1024;
  }
  return Number(res.toFixed(decimals));
};

/** `obj[prop]`, or null when reading it throws, as a getter of a half-initialized object can. */
export const propertyFromObjectOrNull = <Target, Key extends keyof Target>(
  obj: Target,
  prop: Key
): Target[Key] | null => {
  try {
    return obj[prop];
  } catch {
    return null;
  }
};

export const capitalizeFirstLetter = (string: string): string => string.charAt(0).toUpperCase() + string.slice(1);

export const hasProperties = (obj: unknown) => {
  if (!obj) {
    return false;
  }
  return !!Object.keys(obj).length;
};

/** A job of `Pend`: it calls `done` once, with the error it failed with, if any. */
type PendJob = (done: (error?: unknown) => void) => void;

// @note this is a "forked" version of 'pend' npm package use in s3Sync
export class Pend {
  pending: number;
  max: number;
  listeners: ((error: unknown) => void)[];
  waiting: PendJob[];
  error: unknown = null;

  constructor({ max }: { max?: number } = {}) {
    this.pending = 0;
    this.max = max || Infinity;
    this.listeners = [];
    this.waiting = [];
    this.error = null;
  }

  go = (fn: PendJob) => {
    if (this.pending < this.max) {
      this.pendGo(fn);
    } else {
      this.waiting.push(fn);
    }
  };

  wait = (cb: (error: unknown) => void) => {
    if (this.pending === 0) {
      cb(this.error);
    } else {
      this.listeners.push(cb);
    }
  };

  hold = () => {
    return this.pendHold();
  };

  pendHold = () => {
    this.pending += 1;
    let called = false;
    const onCb = (err?: unknown) => {
      if (called) {
        throw new Error('callback called twice');
      }
      called = true;
      this.error = this.error || err;
      this.pending -= 1;
      if (this.waiting.length > 0 && this.pending < this.max) {
        const next = this.waiting.shift();
        if (next) {
          this.pendGo(next);
        }
      } else if (this.pending === 0) {
        const listeners = this.listeners;
        this.listeners = [];
        listeners.forEach(cbListener);
      }
    };
    const cbListener = (listener: (error: unknown) => void) => {
      listener(this.error);
    };

    return onCb;
  };

  pendGo = (fn: PendJob) => {
    fn(this.pendHold());
  };
}

export const getTimeSinceProcessStart = () => {
  return Math.round(process.uptime() * 1000);
};

export const localBuildTsConfigPath = join(process.env.STP_CLI_SOURCE_ROOT || process.cwd(), 'tsconfig.build.json');

export const applyAll = <Value>(functionsArray: ((value: Value) => Value)[], value: Value) => {
  let res = value;
  for (const fn of functionsArray) {
    res = fn(res);
  }
  return res;
};

export const chunkArray = <T>(arr: T[], chunkSize: number): T[][] => {
  return arr.reduce((all: T[][], one: T, i) => {
    const ch = Math.floor(i / chunkSize);

    all[ch] = all[ch] || [];
    all[ch].push(one);
    return all;
  }, []);
};

export const getRandomNumberFromInterval = (min: number, max: number) => {
  return Math.random() * (max - min) + min;
};

export const lowerCaseFirstCharacterOfEveryWord = (sentence: string, wordSeparator: string = '.') => {
  return sentence.split(wordSeparator).map(lowerCaseFirstCharacter).join(wordSeparator);
};

export const lowerCaseFirstCharacterOfObjectKeys = (val: unknown, skipKeyFunction?: (key: string) => boolean): any => {
  if (val == null || typeof val !== 'object') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((v) => lowerCaseFirstCharacterOfObjectKeys(v, skipKeyFunction));
  }
  const ret: { [k: string]: unknown } = {};
  for (const [k, v] of Object.entries(val)) {
    ret[skipKeyFunction && skipKeyFunction(k) ? k : lowerCaseFirstCharacter(k)] = lowerCaseFirstCharacterOfObjectKeys(
      v,
      skipKeyFunction
    );
  }
  return ret;
};

const lowerCaseFirstCharacter = (str: string): string => {
  return str.length > 0 ? `${str[0].toLowerCase()}${str.slice(1)}` : str;
};

export const removeColoringFromString = (str: string) =>
  // eslint-disable-next-line no-control-regex
  str.replace(/[\u001B\u009B][[()#;?]*(?:\d{1,4}(?:;\d{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '');

export const chunkString = (str: string, chunkSize: number): string[] => {
  // Validate chunkSize to ensure it's positive
  if (chunkSize < 1) {
    throw new Error('Chunk size must be at least 1');
  }

  // The regular expression: Match up to `chunkSize` characters globally across the string
  const regexPattern = new RegExp(`.{1,${chunkSize}}`, 'g');

  // Use the regex to split the string into chunks and return the result
  return str.match(regexPattern) || []; // In case of no matches, return an empty array
};

export const settleAllBeforeThrowing = async <const T extends readonly unknown[]>(
  promises: T
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> => {
  const results = await Promise.allSettled(promises);
  return results.map((res) => {
    if (res.status === 'rejected') {
      throw res.reason;
    }
    return res.value;
  }) as { -readonly [K in keyof T]: Awaited<T[K]> };
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const isString = (value: unknown): value is string => typeof value === 'string';

/** The message of a thrown value: an error's message, or anything else as text. */
export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Text with the characters that HTML reads as markup written as character references. */
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** Waits `milliseconds`, or less when `signal` aborts first. Never rejects. */
export const waitUnlessAborted = (milliseconds: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, milliseconds);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
