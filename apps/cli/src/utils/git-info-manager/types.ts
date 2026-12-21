/** A value that neither git nor the CI environment gives is null. */
export type GitInformation = {
  hasUncommitedChanges: boolean;
  username: string | null;
  branch: string | null;
  commit: string | null;
  gitUrl: string | null;
};
