import type { StageCheck } from './types';
import { exampleCheck } from './checks/example';
import { databaseSizeCheck } from './checks/database-size/database-size';
import { powerCheck } from './checks/power';
import { spendCheck } from './checks/spend/spend';

/**
 * Every check of the stage check function, in the order they run. A check runs only when its feature is on in the
 * deployed settings record. To add one, put its file in `checks/` and list it here.
 */
export const STAGE_CHECKS: StageCheck[] = [exampleCheck, powerCheck, spendCheck, databaseSizeCheck];
