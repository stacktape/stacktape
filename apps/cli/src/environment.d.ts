declare module '*.png' {
  const value: string;
  export = value;
}

declare module '*.jpg' {
  const value: string;
  export = value;
}

declare module '*.svg' {
  const value: string;
  export = value;
}

declare module '*.html' {
  const value: string;
  export = value;
}

/** A gzip file imported `with { type: 'file' }`: its path, embedded in compiled executables. */
declare module '*.gz' {
  const path: string;
  export default path;
}

declare module '*.proto' {
  const content: unknown;
  export default content;
}
