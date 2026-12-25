import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { AnyCloudFormationResource } from '@stacktape/cloudformation/resource';
import type { Intrinsic } from '@stacktape/cloudformation/intrinsics';
import type { StackDetails } from '@domain-services/cloudformation-stack-manager/types';
import { tuiManager } from '@application-services/tui-manager';
import { StackStatus } from '@aws-sdk/client-cloudformation';
import { getExportedStackOutputName } from '@stacktape/naming/stack-output-names';
import { cloudformationDiff } from '@utils/cloudformation-diff';
import { serialize } from '@utils/misc';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import compose from '@utils/compose';
import { cancelablePublicMethods, skipInitIfInitialized } from '@utils/decorators';
import { validateStackOutput, validateUniqueness } from '@utils/validator';
import { resourceLimitExceededError, resourceLimitWarning } from './resource-limit';
import { getInitialCfTemplate } from './utils';

export class TemplateManager {
  template: CloudFormationTemplate = getInitialCfTemplate();
  initialTemplate: CloudFormationTemplate = getInitialCfTemplate();
  oldTemplate: CloudFormationTemplate = getInitialCfTemplate();
  #stackName: string | undefined;
  // template which is passed as a part of props is modified in-place
  templateOverrideFunctions: ((template: CloudFormationTemplate) => Promise<void>)[] = [];
  /** The template as it stood when this invocation first finalized it. See {@link beginFinalization}. */
  #preFinalizationTemplate: CloudFormationTemplate | undefined;
  #shownWarnings = new Set<string>();

  init = async ({ stackDetails, stackName }: { stackDetails: StackDetails | undefined; stackName: string }) => {
    this.#stackName = stackName;
    await this.loadOldTemplate({ stackDetails });
  };

  /**
   * Loads the deployed template that changes are compared with. `dev` initializes before it knows the stack and loads
   * it afterwards; `init` runs only once.
   */
  loadOldTemplate = async ({ stackDetails }: { stackDetails: StackDetails | undefined }) => {
    // if stack is deleted we do not bother with getting the template (CF stores it for 90 days)
    if (stackDetails && stackDetails.StackStatus !== StackStatus.DELETE_COMPLETE) {
      if (!stackDetails.StackName) throw new Error('CloudFormation returned a stack without a name.');
      this.oldTemplate = await awsSdkManager.cloudFormation.getTemplate(stackDetails.StackName);
    }
  };

  reset = () => {
    this.template = getInitialCfTemplate();
    this.initialTemplate = getInitialCfTemplate();
    this.oldTemplate = getInitialCfTemplate();
    this.templateOverrideFunctions = [];
    this.#preFinalizationTemplate = undefined;
    this.#shownWarnings.clear();
    this.#stackName = undefined;
  };

  /** Shows a warning about the template once. A deploy finalizes it for the user's confirmation, and again after the build. */
  warnOnce = (message: string) => {
    if (this.#shownWarnings.has(message)) return;
    this.#shownWarnings.add(message);
    tuiManager.warn(message);
  };

  /** The synthesis state before a pass whose result must not stay, such as deploy's confirmation preview. */
  captureSynthesisState = () => ({
    template: serialize(this.template),
    initialTemplate: serialize(this.initialTemplate),
    templateOverrideFunctions: [...this.templateOverrideFunctions],
    preFinalizationTemplate: this.#preFinalizationTemplate && serialize(this.#preFinalizationTemplate)
  });

  restoreSynthesisState = (state: ReturnType<TemplateManager['captureSynthesisState']>) => {
    this.template = state.template;
    this.initialTemplate = state.initialTemplate;
    this.templateOverrideFunctions = state.templateOverrideFunctions;
    this.#preFinalizationTemplate = state.preFinalizationTemplate;
  };

  /**
   * Starts a finalization pass, putting the template back to the state it was in before this invocation finalized it
   * for the first time.
   *
   * One invocation can finalize more than once: a deploy that asked for a hot-swap and cannot have one repackages the
   * jobs it had skipped and finalizes again, so that what is deployed matches the artifacts that actually exist.
   * Finalization is not idempotent — `DependsOn` is concatenated, override functions append to arrays such as an IAM
   * role's `Policies`, and customer-authored transforms are under no obligation to be repeatable — so a second pass
   * run over the first pass's output would deploy a template the user never saw in the diff.
   *
   * Only the template is rewound. Override functions, transforms and the artifact state they read are all consulted
   * again by the caller, which is exactly what lets a later pass observe the newly packaged artifacts.
   */
  beginFinalization = () => {
    if (!this.#preFinalizationTemplate) {
      this.#preFinalizationTemplate = serialize(this.template);
      return;
    }
    this.template = serialize(this.#preFinalizationTemplate);
  };

  getTemplate = (): CloudFormationTemplate => {
    const limitError = resourceLimitExceededError(this.template.Resources);
    if (limitError) throw limitError;
    const limitWarning = resourceLimitWarning(this.template.Resources);
    if (limitWarning) tuiManager.warn(limitWarning);
    return serialize(this.template);
  };

  // @note functions that override final template ... useful when resolving runtime directives
  addFinalTemplateOverrideFn = (fn: (template: CloudFormationTemplate) => Promise<void>) => {
    this.templateOverrideFunctions.push(fn);
  };

  /**
   * this method should only be called from calculatedStackOverviewManager
   */
  addResource = (resourceInfo: {
    cfLogicalName: string;
    resource: AnyCloudFormationResource;
    initial?: boolean;
    // nameChain: string[]; // required just so we don't forget to add it to every place
  }) => {
    const { cfLogicalName, resource, initial } = resourceInfo;
    validateUniqueness(cfLogicalName, resource.Type, this.template.Resources);
    this.template.Resources[cfLogicalName] = resource;
    if (initial) {
      this.initialTemplate.Resources[cfLogicalName] = resource;
    }
  };

  addTemplateTransformMacro = ({ macro }: { macro: string }) => {
    if (!this.template.Transform) {
      this.template.Transform = [macro];
      return;
    }
    if (!this.template.Transform.includes(macro)) {
      this.template.Transform = Array.isArray(this.template.Transform)
        ? [...this.template.Transform, macro]
        : [this.template.Transform, macro];
    }
  };

  addTemplateHook = ({ hookLogicalName, hook }: { hookLogicalName: string; hook: unknown }) => {
    (this.template.Hooks ??= {})[hookLogicalName] = hook;
  };

  getOldTemplateDiff = () => {
    return cloudformationDiff().diffTemplate(this.oldTemplate, this.getTemplate());
  };

  getCfResourceFromTemplate = (cfLogicalName: string) => {
    return this.template.Resources[cfLogicalName];
  };

  addStackOutput = ({
    cfOutputName,
    value,
    description,
    exportOutput,
    overwriteExisting = false
  }: {
    cfOutputName: string;
    value: string | number | boolean | Intrinsic;
    description?: string;
    exportOutput?: boolean;
    overwriteExisting?: boolean;
  }) => {
    const stackName = this.#stackName;
    if (exportOutput && !stackName) {
      throw new Error('Template manager was used before its stack name was initialized.');
    }
    // An intrinsic stays the object it is; a number or a boolean becomes the text an output holds.
    const Value = typeof value === 'object' ? value : String(value);

    if (!overwriteExisting) {
      validateStackOutput(cfOutputName, this.template, Value);
    }

    const output = {
      Value,
      ...(description ? { Description: description } : {}),
      ...(exportOutput && stackName ? { Export: { Name: getExportedStackOutputName(cfOutputName, stackName) } } : {})
    };

    (this.template.Outputs ??= {})[cfOutputName] = output;
  };
}

export const templateManager = compose(skipInitIfInitialized, cancelablePublicMethods)(new TemplateManager());
