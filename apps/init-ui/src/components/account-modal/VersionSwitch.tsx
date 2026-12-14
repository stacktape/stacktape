/*
 * FOR THE OWNER'S REVIEW ONLY. Removed, with the three versions not picked, once he has picked one of the four.
 *
 * A row of four buttons in a corner of the modal's overlay, outside the dialog, that switches between the versions of
 * the account modal at once. The choice is kept in `localStorage`; `?modal=a` (b, c, d) in the address sets it, for
 * pictures of each.
 */

import { useState } from 'react';
import { createPortal } from 'react-dom';

export type ModalVersion = 'a' | 'b' | 'c' | 'd';

const ALL: readonly ModalVersion[] = ['a', 'b', 'c', 'd'];
const KEY = 'stacktape-init:account-modal-version';

const isVersion = (value: string | null | undefined): value is ModalVersion => ALL.includes(value as ModalVersion);

const firstVersion = (): ModalVersion => {
  const fromAddress = new URLSearchParams(window.location.search).get('modal')?.toLowerCase();
  if (isVersion(fromAddress)) return fromAddress;
  try {
    const kept = window.localStorage.getItem(KEY);
    if (isVersion(kept)) return kept;
  } catch {
    // Storage refused: the default.
  }
  return 'a';
};

export function useModalVersion() {
  const [version, setVersion] = useState(firstVersion);
  const change = (next: ModalVersion) => {
    setVersion(next);
    try {
      window.localStorage.setItem(KEY, next);
    } catch {
      // Kept for this page only.
    }
  };
  return [version, change] as const;
}

export function VersionSwitch({
  version,
  onChange
}: {
  version: ModalVersion;
  onChange: (next: ModalVersion) => void;
}) {
  return createPortal(
    <fieldset className="w-modal-versions">
      <legend className="sr-only">Account modal version</legend>
      {ALL.map((each) => (
        <button
          aria-pressed={each === version}
          key={each}
          onClick={() => onChange(each)}
          // The focus stays in the dialog: the switch is not part of what is reviewed.
          onMouseDown={(event) => event.preventDefault()}
          type="button"
        >
          {each.toUpperCase()}
        </button>
      ))}
    </fieldset>,
    document.body
  );
}
