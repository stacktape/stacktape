import type { EnrichedCwContainerProps } from '@domain-services/packaging-manager/types';
import type { Spinner } from '@application-services/tui-manager';
import type { PackagingOutput } from '@stacktape/packaging/runtime-contracts';
import { tuiManager } from '@application-services/tui-manager';
import { packagingManager } from '@domain-services/packaging-manager';

type PrepareImageOptions = {
  isRepackage?: boolean;
  /** External spinner to use (for parallel operations). If not provided, creates its own spinner. */
  spinner?: Spinner;
};

export type PrepareImageResult = {
  imageName: string;
  sourceFiles: string[];
  distFolderPath?: string;
  /** Final message from packaging (e.g., "Container image · 343 MB") */
  details?: string;
};

export const prepareImage = async (
  { jobName, workloadName, packaging, resources }: EnrichedCwContainerProps,
  options: PrepareImageOptions = {}
): Promise<PrepareImageResult> => {
  if (packaging.type === 'prebuilt-image') {
    return { imageName: packaging.properties.image, sourceFiles: [] };
  }

  const { isRepackage, spinner: externalSpinner } = options;

  // Use external spinner if provided (for parallel operations), otherwise create our own
  const spinnerText = isRepackage ? 'Re-packaging container' : 'Packaging container';
  const spinner = externalSpinner || tuiManager.createSpinner({ text: spinnerText });
  const activity = tuiManager.createSpinnerActivity(spinner, jobName);

  const { imageName, imageId, sourceFiles, distFolderPath } = (await packagingManager.packageWorkload({
    packaging,
    target: 'container',
    jobName,
    workloadName,
    commandCanUseCache: false,
    dockerBuildOutputArchitecture: packagingManager.getTargetCpuArchitectureForContainer(resources),
    activity,
    devMode: true
  })) as PackagingOutput;

  const details = activity.lastMessage;

  // Only complete the spinner if we created it ourselves
  if (!externalSpinner) {
    spinner.success({ details });
  }

  // The run starts the image this build reported, by its ID: a build of another session (a second checkout of the
  // project, or a deploy of the stage) can move the name to its own image before the container starts.
  const image = imageId ?? imageName;
  // A container build always reports its image and the files it was built from.
  if (!image || !sourceFiles) throw new Error(`Packaging ${jobName} reported no image or source files.`);
  return {
    imageName: image,
    sourceFiles: sourceFiles.map(({ path }) => path),
    distFolderPath,
    details
  };
};
