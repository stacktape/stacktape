import type { CreateNodeOptions, DocumentOptions, ParseOptions, SchemaOptions, ToStringOptions } from 'yaml';
import yaml from 'yaml';

// yaml.scalarOptions.str.defaultType = Type.QUOTE_SINGLE;

export const parseYaml = yaml.parse;

/**
 * Parses YAML without letting the parser print anything. Its warnings and errors quote the source line, and a config
 * can hold environment values and secrets, so neither may reach a terminal or a CI log. An invalid document throws an
 * error that names only the position.
 */
export const parseYamlQuietly = (text: string): unknown => {
  const document = yaml.parseDocument(text, { logLevel: 'silent' });
  const [error] = document.errors;
  if (error) {
    const position = error.linePos?.[0];
    throw new Error(`The YAML is not valid${position ? ` at line ${position.line}, column ${position.col}` : ''}.`);
  }
  return document.toJS({ maxAliasCount: 100 });
};
type StringifyOptions = DocumentOptions & SchemaOptions & ParseOptions & CreateNodeOptions & ToStringOptions;

export const stringifyToYaml = (value: unknown, options?: StringifyOptions) => {
  const stringifiedYaml = yaml.stringify(value, options);
  // replacing all string values (which are considered boolean in older versions of yaml) with quoted versions
  // otherwise cloudformation will treat them as boolean values
  return stringifiedYaml
    .replaceAll(': no\n', ': "no"\n')
    .replaceAll(': yes\n', ': "yes"\n')
    .replaceAll(': NO\n', ': "NO"\n')
    .replaceAll(': YES\n', ': "yes"\n')
    .replaceAll(': on\n', ': "on"\n')
    .replaceAll(': ON\n', ': "ON"\n')
    .replaceAll(': off\n', ': "off"\n')
    .replaceAll(': OFF\n', ': "OFF"\n');
};
