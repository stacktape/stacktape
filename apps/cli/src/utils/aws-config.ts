import { fsPaths } from 'src/config/runtime-paths';
import uniq from 'lodash/uniq';
import { adjustIniFileContent, getIniFileContent } from '@utils/fs-utils';

export const upsertAwsProfile = async (profile: string, awsAccessKeyId: string, awsSecretAccessKey: string) => {
  return adjustIniFileContent(fsPaths.awsCredentialsFilePath(), (content) => {
    const existing = content[profile];
    return {
      ...content,
      [profile]: {
        ...(typeof existing === 'object' && existing !== null ? existing : {}),
        aws_access_key_id: awsAccessKeyId,
        aws_secret_access_key: awsSecretAccessKey
      }
    };
  });
};

export const deleteAwsProfile = (profile: string) => {
  return Promise.all([
    adjustIniFileContent(fsPaths.awsCredentialsFilePath(), (content) => {
      delete content[profile];
      return content;
    }),
    adjustIniFileContent(fsPaths.awsConfigFilePath(), (content) => {
      delete content[profile];
      delete content[`profile ${profile}`];
      return content;
    })
  ]);
};

export const getAvailableAwsProfiles = async () => {
  const [credsFileContent, configFileContent] = await Promise.all([
    getIniFileContent(fsPaths.awsCredentialsFilePath()),
    getIniFileContent(fsPaths.awsConfigFilePath())
  ]);

  return uniq([
    ...Object.keys(configFileContent || {}).map((profile) => profile.replace('profile ', '')),
    ...Object.keys(credsFileContent || {})
  ]);
};

export const loadAwsConfigFileContent = () => {
  return getIniFileContent(fsPaths.awsConfigFilePath());
};

/**
 * The region of a profile in a parsed AWS config file. The config file names a profile's section `[profile name]` and
 * the default one `[default]`; a bare `[name]` section is accepted too, as the AWS CLI does for the credentials file.
 */
export const profileRegionFromConfig = (content: unknown, profile: string): string | undefined => {
  if (!content || typeof content !== 'object') return undefined;
  const sections = content as Record<string, unknown>;
  for (const sectionName of profile === 'default' ? ['default'] : [`profile ${profile}`, profile]) {
    const section = sections[sectionName];
    const region = section && typeof section === 'object' ? (section as Record<string, unknown>).region : undefined;
    if (typeof region === 'string' && region) return region;
  }
  return undefined;
};

export const listAwsProfiles = async (credentialsFilePath = fsPaths.awsCredentialsFilePath()) => {
  const credsFileContent = (await getIniFileContent(credentialsFilePath)) || {};

  return Object.entries(credsFileContent).flatMap(([profile, data]) => {
    if (
      typeof data !== 'object' ||
      data === null ||
      !('aws_access_key_id' in data) ||
      !('aws_secret_access_key' in data) ||
      typeof data.aws_access_key_id !== 'string' ||
      typeof data.aws_secret_access_key !== 'string'
    ) {
      return [];
    }
    const { aws_access_key_id, aws_secret_access_key } = data;
    return [
      {
        profile,
        AWS_ACCESS_KEY_ID: aws_access_key_id,
        AWS_SECRET_ACCESS_KEY: aws_secret_access_key
      }
    ];
  });
};

export type AwsProfileDescription = {
  name: string;
  kind: 'sso' | 'login' | 'keys' | 'role' | 'other';
  region?: string;
};

/**
 * The AWS profiles on this machine, by name, with how each signs in and its region: what a person needs to pick one.
 * Never the keys. A profile in either file counts; the config file's `[profile name]` and `[default]` sections and the
 * credentials file's `[name]` sections name the same profiles.
 */
export const describeAwsProfiles = ({
  credentials,
  config
}: {
  credentials: unknown;
  config: unknown;
}): AwsProfileDescription[] => {
  const sections = (content: unknown) =>
    content !== null && typeof content === 'object' ? (content as Record<string, unknown>) : {};
  const field = (section: unknown, key: string) =>
    section !== null && typeof section === 'object' ? (section as Record<string, unknown>)[key] : undefined;
  const configSections = sections(config);
  const credentialSections = sections(credentials);
  const names = uniq([
    ...Object.keys(configSections)
      .filter((name) => name === 'default' || name.startsWith('profile '))
      .map((name) => name.replace(/^profile /, '')),
    ...Object.keys(credentialSections).filter((name) => typeof credentialSections[name] === 'object')
  ]);
  return names.map((name) => {
    const settings = configSections[name === 'default' ? 'default' : `profile ${name}`] ?? configSections[name];
    const keys = credentialSections[name];
    const kind =
      field(settings, 'sso_session') !== undefined || field(settings, 'sso_start_url') !== undefined
        ? 'sso'
        : field(settings, 'role_arn') !== undefined || field(keys, 'role_arn') !== undefined
          ? 'role'
          : typeof field(keys, 'aws_access_key_id') === 'string' ||
              typeof field(settings, 'aws_access_key_id') === 'string'
            ? 'keys'
            : typeof field(settings, 'login_session') === 'string'
              ? 'login'
              : 'other';
    const region = profileRegionFromConfig(config, name);
    return { name, kind, ...(region === undefined ? {} : { region }) };
  });
};

/** {@link describeAwsProfiles} for this machine's `~/.aws` files. */
export const getAwsProfileDescriptions = async (): Promise<AwsProfileDescription[]> => {
  const [credentials, config] = await Promise.all([
    getIniFileContent(fsPaths.awsCredentialsFilePath()),
    getIniFileContent(fsPaths.awsConfigFilePath())
  ]);
  return describeAwsProfiles({ credentials, config });
};

type IniSection = { header: string; values: Record<string, string> };

/**
 * Sets keys of sections in an AWS config file's text, leaving every other line as it was: comments, order, spacing,
 * the other keys of a section and the sections it does not name. A key that exists is changed in place, a missing one
 * is added at the end of its section, and a missing section is appended.
 */
export const upsertIniSections = (text: string, sections: IniSection[]): string => {
  let lines = text === '' ? [] : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const headerOf = (line: string) => /^\s*\[\s*([^\]]+?)\s*\]\s*(?:[#;].*)?$/.exec(line)?.[1]?.replace(/\s+/g, ' ');
  const keyOf = (line: string) => /^\s*([^=#;\s][^=]*?)\s*=/.exec(line)?.[1];
  for (const { header, values } of sections) {
    const start = lines.findIndex((line) => headerOf(line) === header);
    if (start === -1) {
      while (lines.length > 0 && lines.at(-1)!.trim() === '') lines = lines.slice(0, -1);
      lines = [
        ...lines,
        ...(lines.length === 0 ? [] : ['']),
        `[${header}]`,
        ...Object.entries(values).map(([key, value]) => `${key} = ${value}`)
      ];
      continue;
    }
    let end = start + 1;
    while (end < lines.length && headerOf(lines[end]!) === undefined) end += 1;
    const body = lines.slice(start + 1, end);
    const missing = new Map(Object.entries(values));
    const updated = body.map((line) => {
      const key = keyOf(line);
      if (key === undefined || !missing.has(key)) return line;
      const value = missing.get(key)!;
      missing.delete(key);
      return `${key} = ${value}`;
    });
    // New keys go after the section's last key, before the blank lines and comments that lead to the next section.
    let insertAt = updated.length;
    while (insertAt > 0 && keyOf(updated[insertAt - 1]!) === undefined) insertAt -= 1;
    const added = [...missing].map(([key, value]) => `${key} = ${value}`);
    lines = [
      ...lines.slice(0, start + 1),
      ...updated.slice(0, insertAt),
      ...added,
      ...updated.slice(insertAt),
      ...lines.slice(end)
    ];
  }
  return `${lines.join('\n')}\n`;
};

/**
 * Writes an IAM Identity Center profile in the `sso-session` style, as `aws configure sso` does: the session, and the
 * profile that uses it. Everything else in the AWS config file stays as it was.
 */
export const writeSsoProfile = async ({
  profile,
  sessionName,
  startUrl,
  ssoRegion,
  accountId,
  roleName,
  region
}: {
  profile: string;
  sessionName: string;
  startUrl: string;
  ssoRegion: string;
  accountId: string;
  roleName: string;
  /** The region commands with this profile use. */
  region?: string;
}) => {
  const { mkdir, readFile, writeFile } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  const path = fsPaths.awsConfigFilePath();
  const current = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const next = upsertIniSections(current, [
    {
      header: `sso-session ${sessionName}`,
      values: { sso_start_url: startUrl, sso_region: ssoRegion, sso_registration_scopes: 'sso:account:access' }
    },
    {
      header: profile === 'default' ? 'default' : `profile ${profile}`,
      values: {
        sso_session: sessionName,
        sso_account_id: accountId,
        sso_role_name: roleName,
        ...(region === undefined ? {} : { region })
      }
    }
  ]);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, next);
};

/** Why a profile can't hold a browser sign-in: it has keys, which the AWS SDK would use instead of the sign-in. */
export const loginProfileConflict = async (profile: string): Promise<string | undefined> => {
  const [credentials, config] = await Promise.all([
    getIniFileContent(fsPaths.awsCredentialsFilePath()),
    getIniFileContent(fsPaths.awsConfigFilePath())
  ]);
  const field = (content: unknown, section: string, key: string) => {
    const value =
      content !== null && typeof content === 'object'
        ? (content as Record<string, Record<string, unknown> | undefined>)[section]?.[key]
        : undefined;
    return typeof value === 'string' && value !== '' ? value : undefined;
  };
  const configSection = profile === 'default' ? 'default' : `profile ${profile}`;
  if (
    field(credentials, profile, 'aws_access_key_id') !== undefined ||
    field(config, configSection, 'aws_access_key_id') !== undefined
  ) {
    return `Profile "${profile}" has an access key, which AWS tools would use instead of the browser sign-in.`;
  }
  for (const key of ['sso_session', 'sso_start_url', 'role_arn', 'credential_process', 'web_identity_token_file']) {
    if (field(config, configSection, key) !== undefined || field(credentials, profile, key) !== undefined) {
      return `Profile "${profile}" already gets its credentials another way (${key}).`;
    }
  }
  return undefined;
};

/**
 * Writes a profile that uses a browser sign-in (`login_session`), as `aws login` does. Refuses a profile with keys or
 * another credential source: the AWS SDK would use those instead, so the two must never share a profile.
 */
export const writeLoginProfile = async ({
  profile,
  loginSession,
  region
}: {
  profile: string;
  loginSession: string;
  /** The region commands with this profile use. */
  region?: string;
}) => {
  const conflict = await loginProfileConflict(profile);
  if (conflict !== undefined) throw new Error(conflict);
  const { mkdir, readFile, writeFile } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  const path = fsPaths.awsConfigFilePath();
  const current = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const next = upsertIniSections(current, [
    {
      header: profile === 'default' ? 'default' : `profile ${profile}`,
      values: { login_session: loginSession, ...(region === undefined ? {} : { region }) }
    }
  ]);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, next);
};

/**
 * The profile a browser sign-in is saved as: the one that already holds this principal's sign-in, `default` on a
 * machine without profiles, or one named after the user (`alice`, `root`) beside the others.
 */
export const loginProfileName = async ({ loginSession, label }: { loginSession: string; label: string }) => {
  const config = (await getIniFileContent(fsPaths.awsConfigFilePath())) as
    | Record<string, Record<string, unknown>>
    | undefined;
  for (const [section, values] of Object.entries(config ?? {})) {
    if (values?.login_session === loginSession && (section === 'default' || section.startsWith('profile '))) {
      return section.replace(/^profile /, '');
    }
  }
  const taken = new Set((await getAwsProfileDescriptions().catch(() => [])).map((entry) => entry.name));
  if (taken.size === 0) return 'default';
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'aws';
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? base : `${base}-${index}`;
    if (!taken.has(name)) return name;
  }
};
