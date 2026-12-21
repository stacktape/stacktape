// Types for the workspace tool tests, which import the rule's helpers.
export declare const portablePath: (file: string) => string;
export declare const importTarget: (file: string, specifier: string) => string;
export declare const isCheckedPath: (relativePath: string) => boolean;
export declare const isCheckedFile: (file: string) => boolean;
export declare const declaredNames: (text: string) => Set<string>;
export declare const forbiddingRule: (from: string, to: string) => string | undefined;
export declare const noReimplementedHelperRule: object;
