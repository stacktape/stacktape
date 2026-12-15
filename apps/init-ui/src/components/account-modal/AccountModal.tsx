import { useEffect, type ReactNode } from 'react';
import { useMediaQuery } from '../../workspace/use-media-query';
import { markOfferShown } from '../AccountBox';
import '../account-box.css';
import './account-modal.css';
import { AfterDeploy } from './features/AfterDeploy';
import { ConsoleWindow } from './features/ConsoleWindow';
import './features/features.css';
import { PlainList } from './features/PlainList';
import type { Density, FeaturesProps } from './features/scene';
import { ThreePictures } from './features/ThreePictures';
import type { FeaturesVersion } from './features/versions';
import { WithAndWithout } from './features/WithAndWithout';
import { YourStack } from './features/YourStack';
import { LayoutA } from './LayoutA';
import { LayoutB } from './LayoutB';
import { LayoutC } from './LayoutC';
import type { AccountModalProps, LayoutProps } from './shared';
import { useModalChoice, VersionSwitch, type ModalLayout } from './VersionSwitch';

// FOR THE OWNER'S REVIEW ONLY: the layouts and the features versions the review switch picks from.
const LAYOUTS: Record<ModalLayout, (props: LayoutProps) => ReactNode> = { a: LayoutA, b: LayoutB, c: LayoutC };
const FEATURES: Record<FeaturesVersion, (props: FeaturesProps) => ReactNode> = {
  1: PlainList,
  2: ThreePictures,
  3: ConsoleWindow,
  4: YourStack,
  5: WithAndWithout,
  6: AfterDeploy
};
const PICTURED: ReadonlySet<FeaturesVersion> = new Set([2, 3, 4]);

/**
 * What a person who is not signed in to Stacktape sees when they press the Deploy step's button: the offer of an
 * optional account, with what it gives, the sign-up (or sign-in) in it, and a quiet way to deploy without one. Whichever
 * way the sign-in finishes, it deploys. Closing it starts nothing.
 */
export function AccountModal(props: AccountModalProps) {
  const { state, stage, region, isOpen, onShown, onDeploy } = props;
  const choice = useModalChoice();
  const isSignedIn = state.stacktapeAccount?.signedIn === true;
  useEffect(() => {
    if (!isOpen) return;
    markOfferShown(state.projectName);
    onShown('deploy');
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- said once each time it opens.
  }, [isOpen]);
  // However the sign-in finished (the form, the Console's page in another tab, an organization chosen), it deploys.
  useEffect(() => {
    if (isOpen && isSignedIn) onDeploy(false);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, as the sign-in completes.
  }, [isOpen, isSignedIn]);

  const Layout = LAYOUTS[choice.layout];
  // A phone has no room for a picture above the form: the versions that draw one say the plain list's words instead.
  const isPhone = useMediaQuery('(max-width: 560px)');
  const Features = FEATURES[isPhone && PICTURED.has(choice.features) ? 1 : choice.features];
  const features = (density: Density) => <Features density={density} region={region} stage={stage} state={state} />;
  return (
    <>
      <Layout
        {...props}
        features={features}
        hasFinePrint={choice.features !== 5}
        variant={`is-${choice.layout} is-f${choice.features}`}
      />
      {isOpen && <VersionSwitch choice={choice} />}
    </>
  );
}
