/*
 * FOR THE OWNER'S REVIEW ONLY. Removed, with the layouts and features versions not picked, once he has picked a pair.
 *
 * A small panel in the top-left corner of the modal's overlay, outside the dialog, with two rows of buttons: the
 * layout (A to C) and the way the modal shows what an account gives (1 to 6). The choice is kept in `localStorage`;
 * `?modal=a` (b, c) and `?features=1` (to 6) in the address set it, for pictures of each.
 */

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { FEATURE_NAMES, type FeaturesVersion } from './features/versions';

export type ModalLayout = 'a' | 'b' | 'c';

const LAYOUTS: Readonly<Record<ModalLayout, string>> = { a: 'One column', b: 'Two columns', c: 'Two cards' };
const LAYOUT_KEYS = Object.keys(LAYOUTS) as ModalLayout[];
const FEATURE_KEYS = Object.keys(FEATURE_NAMES).map(Number) as FeaturesVersion[];

const LAYOUT_KEY = 'stacktape-init:account-modal-layout';
const FEATURES_KEY = 'stacktape-init:account-modal-features';

const fromAddressOrKept = <Value extends string | number>(
  parameter: string,
  key: string,
  all: readonly Value[],
  read: (raw: string) => Value,
  fallback: Value
): Value => {
  const isOne = (raw: string | null | undefined): raw is string => raw != null && all.includes(read(raw));
  const fromAddress = new URLSearchParams(window.location.search).get(parameter)?.toLowerCase();
  if (isOne(fromAddress)) return read(fromAddress);
  try {
    const kept = window.localStorage.getItem(key);
    if (isOne(kept)) return read(kept);
  } catch {
    // Storage refused: the default.
  }
  return fallback;
};

const keep = (key: string, value: string | number) => {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Kept for this page only.
  }
};

/** The layout and the features version the modal shows: by default B with the three pictures. */
export function useModalChoice() {
  const [layout, setLayout] = useState(() =>
    fromAddressOrKept<ModalLayout>('modal', LAYOUT_KEY, LAYOUT_KEYS, (raw) => raw as ModalLayout, 'b')
  );
  const [features, setFeatures] = useState(() =>
    fromAddressOrKept<FeaturesVersion>(
      'features',
      FEATURES_KEY,
      FEATURE_KEYS,
      (raw) => Number(raw) as FeaturesVersion,
      2
    )
  );
  return {
    layout,
    features,
    setLayout: (next: ModalLayout) => {
      setLayout(next);
      keep(LAYOUT_KEY, next);
    },
    setFeatures: (next: FeaturesVersion) => {
      setFeatures(next);
      keep(FEATURES_KEY, next);
    }
  };
}

export function VersionSwitch({ choice }: { choice: ReturnType<typeof useModalChoice> }) {
  return createPortal(
    <div className="w-modal-versions">
      <SwitchRow
        label="Layout"
        onChange={choice.setLayout}
        options={LAYOUT_KEYS.map((key) => ({ key, text: key.toUpperCase(), title: LAYOUTS[key] }))}
        value={choice.layout}
      />
      <SwitchRow
        label="Features"
        onChange={choice.setFeatures}
        options={FEATURE_KEYS.map((key) => ({ key, text: String(key), title: FEATURE_NAMES[key] }))}
        value={choice.features}
      />
    </div>,
    document.body
  );
}

function SwitchRow<Key extends string | number>({
  label,
  options,
  value,
  onChange
}: {
  label: string;
  options: Array<{ key: Key; text: string; title: string }>;
  value: Key;
  onChange: (next: Key) => void;
}) {
  return (
    <fieldset>
      <legend>{label}</legend>
      {options.map(({ key, text, title }) => (
        <button
          aria-pressed={key === value}
          key={key}
          onClick={() => onChange(key)}
          // The focus stays in the dialog: the switch is not part of what is reviewed.
          onMouseDown={(event) => event.preventDefault()}
          title={title}
          type="button"
        >
          {text}
        </button>
      ))}
    </fieldset>
  );
}
