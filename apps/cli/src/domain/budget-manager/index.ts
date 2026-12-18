import type { BudgetInfo } from '@domain-services/budget-manager/types';
import type { Budget } from '@aws-sdk/client-budgets';
import { operationProgress, type Activity } from '@application-services/operation-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { allAwsEndpointsAreLoopback } from '@utils/local-aws-endpoint';
import { CliError } from '@utils/errors';
import compose from '@utils/compose';
import { cancelablePublicMethods, skipInitIfInitialized } from '@utils/decorators';

class BudgetManager {
  budgets: Budget[] = [];

  private get skipsLocalCostDiscovery() {
    if (process.env.STP_SKIP_COST_DISCOVERY !== '1') return false;
    const isLoopback = allAwsEndpointsAreLoopback();
    if (!isLoopback) {
      throw new CliError({
        category: 'CONFIG',
        code: 'LOCAL_COST_DISCOVERY_ONLY',
        message:
          'Skipping cost discovery requires a loopback AWS_ENDPOINT_URL, loopback service overrides, and configured endpoints enabled.'
      });
    }
    return true;
  }

  init = async ({ parent }: { parent?: Activity } = {}) => {
    const fetchBudgetInfoActivity = operationProgress.start(
      { kind: 'FETCH_BUDGET_INFO', title: 'Fetching budget info', ...(parent && { instance: 'Cost budgets' }) },
      parent
    );
    // Local AWS emulators have no billing data; omission requires both an opt-in and a loopback endpoint.
    if (this.skipsLocalCostDiscovery) {
      this.budgets = [];
      fetchBudgetInfoActivity.succeed();
      return;
    }
    await this.loadBudgets();
    fetchBudgetInfoActivity.succeed();
  };

  loadBudgets = async () => {
    if (this.skipsLocalCostDiscovery) {
      this.budgets = [];
      return;
    }
    this.budgets = await awsSdkManager.costManagement.listBudgets({
      accountId: globalStateManager.targetAwsAccount.awsAccountId
    });
  };

  getBudgetInfoForSpecifiedStack = ({ stackName }: { stackName: string }): BudgetInfo => {
    const stackBudget = this.budgets.find(
      ({ BudgetName }) =>
        BudgetName.startsWith(cfLogicalNames.stackBudget(stackName)) && BudgetName.includes(globalStateManager.region)
    );
    return {
      actualSpend: stackBudget?.CalculatedSpend?.ActualSpend,
      forecastedSpend: stackBudget?.CalculatedSpend?.ForecastedSpend
    };
  };
}

export const budgetManager = compose(skipInitIfInitialized, cancelablePublicMethods)(new BudgetManager());
