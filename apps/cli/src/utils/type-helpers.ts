export type ArgType<T> = T extends (arg: infer U) => unknown ? U : never;
export type Subtype<T, U extends T> = U;

export type Entries<T> = {
  [K in keyof T]-?: [K, T[K]];
}[keyof T][];
