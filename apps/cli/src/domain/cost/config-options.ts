import { createConfigEditSupport as createEditSupport, type ConfigSchema } from '@stacktape/cost/edit-support';
import { stacktapeConfigSchema } from '../../../@generated/schemas/validate-config-zod';

/** Whether the config this CLI validates accepts an edit, decided by the generated schema it ships with. */
export const createConfigEditSupport = (schema: ConfigSchema = stacktapeConfigSchema) => createEditSupport(schema);
