import { requirePresent } from '../_utils/require-present';
import type { StpServiceCustomResourceProperties } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { templateManager } from '@domain-services/template-manager';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { PARENT_IDENTIFIER_SHARED_GLOBAL } from 'src/config/constants';
import { processAllNodes } from '@utils/misc';
import { escapeCloudformationSecretDynamicReference } from '@utils/stack-info-map-sensitive-values';
import { getStpServiceCustomResource } from '../_utils/custom-resource';

export const resolveSensitiveDataCustomResource = () => {
  const cfLogicalName = cfLogicalNames.customResourceSensitiveData();
  calculatedStackOverviewManager.addCfChildResource({
    resource: getStpServiceCustomResource<'sensitiveData'>({
      sensitiveData: []
    }),
    cfLogicalName,
    nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL]
  });
  templateManager.addFinalTemplateOverrideFn(async (template) => {
    // here we are collecting sensitive data from resources referencable params
    // in future we can collect sensitive data from other places if desired
    const sensitiveDataWithDirectivesToResolve = Object.values(calculatedStackOverviewManager.stackInfoMap.resources)
      .map(({ referencableParams }) =>
        Object.values(referencableParams || {})
          .map((param) => requirePresent(param, 'referenceable parameter'))
          .filter(({ ssmParameterName }) => ssmParameterName)
          .map(({ value, ssmParameterName }) => ({
            value,
            ssmParameterName
          }))
      )
      .flat();

    const sensitiveDataWithResolvedDirectives = await configManager.resolveDirectives<
      NonNullable<StpServiceCustomResourceProperties['sensitiveData']>
    >({ itemToResolve: sensitiveDataWithDirectivesToResolve, resolveRuntime: true });

    const sensitiveDataWithEscapedReferences = await Promise.all(
      sensitiveDataWithResolvedDirectives.map(async ({ ssmParameterName, value }) => {
        return {
          ssmParameterName,
          value: await processAllNodes(value, escapeCloudformationSecretDynamicReference)
        };
      })
    );

    (template.Resources[cfLogicalName].Properties as StpServiceCustomResourceProperties).sensitiveData =
      sensitiveDataWithEscapedReferences;
  });
};
