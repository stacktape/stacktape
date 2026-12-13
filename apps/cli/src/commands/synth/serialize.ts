import { extname } from 'node:path';
import { stringifyToYaml } from '@utils/yaml';

/** The template as `--out` asks for it: JSON for a `.json` path, YAML for any other. */
export const serializeTemplateForPath = (templatePath: string, template: unknown) =>
  extname(templatePath).toLowerCase() === '.json'
    ? `${JSON.stringify(template, null, 2)}\n`
    : stringifyToYaml(template);
