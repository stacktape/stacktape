import { useEffect, type ReactNode } from 'react';
import { markOfferShown } from '../AccountBox';
import '../account-box.css';
import './account-modal.css';
import type { AccountModalProps } from './shared';
import { VersionA } from './VersionA';
import { VersionB } from './VersionB';
import { VersionC } from './VersionC';
import { VersionD } from './VersionD';
import { useModalVersion, VersionSwitch, type ModalVersion } from './VersionSwitch';

const VERSIONS: Record<ModalVersion, (props: AccountModalProps) => ReactNode> = {
  a: VersionA,
  b: VersionB,
  c: VersionC,
  d: VersionD
};

/**
 * What a person who is not signed in to Stacktape sees when they press the Deploy step's button: the offer of a free
 * account, with the sign-up (or sign-in) in it, and a quiet way to deploy without one. Whichever way the sign-in
 * finishes, it deploys. Closing it starts nothing.
 */
export function AccountModal(props: AccountModalProps) {
  const { state, isOpen, onShown, onDeploy } = props;
  const [version, setVersion] = useModalVersion();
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

  const Version = VERSIONS[version];
  return (
    <>
      <Version {...props} />
      {isOpen && <VersionSwitch onChange={setVersion} version={version} />}
    </>
  );
}
