import { Checkbox } from '@stacktape/ui-react/checkbox';
import { BiErrorCircle } from 'react-icons/bi';
import type { ConfigResources } from '../../config-resources';
import { partName } from '../../part-names';
import type { WizardState } from '../../session';
import { FIELD, stackChanges, type ChangedResource } from './deploy-readiness';

type Updateable = Extract<NonNullable<WizardState['deployTarget']>, { status: 'updateable' }>;

const named = (resource: ChangedResource) => partName(resource.name, { type: resource.type, properties: {} }, []);

/** What a click that did nothing says, on the card and at the button: the stack was not as the page had last seen it. */
export const stackChangedText = (isNew: boolean) =>
  isNew
    ? "Couldn't deploy because a stack with this name now exists in AWS."
    : "Couldn't update because the stack changed in AWS. Check what changed, then try again.";

/**
 * What a deploy over a running stack does, right above the button that does it: that it is an update, what it adds
 * and removes by name, and a tick when removing something deletes the data in it.
 */
export function StackUpdate({
  target,
  resources,
  filename,
  existingFilename,
  hasChanged,
  isNew,
  isAccepted,
  showMissing,
  isLocked,
  idSuffix,
  onAccept
}: {
  target: Updateable;
  resources: ConfigResources;
  /** The file this deploys, and the project's own one it stands beside. */
  filename: string;
  existingFilename: string | undefined;
  /** The stack changed between the page's check and the click, so the click did nothing. */
  hasChanged: boolean;
  /** There was no stack when Deploy was pressed. */
  isNew: boolean;
  isAccepted: boolean;
  /** Deploy was pressed without the tick. */
  showMissing: boolean;
  isLocked: boolean;
  /** The page prints this twice, for two widths; ids stay apart. */
  idSuffix: string;
  onAccept: (accepted: boolean) => void;
}) {
  const changes = stackChanges(target, resources);
  const lost = changes?.removed.filter((resource) => resource.holdsData) ?? [];
  return (
    <div className="w-update" id={`deploy-update${idSuffix}`}>
      <p className="w-update-title">
        <BiErrorCircle aria-hidden size={16} />
        <span>
          {hasChanged ? `${stackChangedText(isNew)} ` : ''}
          <span className="w-nobreak">{target.stackName}</span> is already running. Deploying updates it
          {existingFilename === undefined ? '' : ` using ${filename}, not your ${existingFilename}`}.
        </span>
      </p>
      {changes === undefined ? (
        <p className="w-update-line">Updating deletes any resource not in {filename}.</p>
      ) : (
        <>
          {changes.removed.length > 0 && (
            <ul className="w-update-list is-removed">
              {changes.removed.map((resource) => (
                <li key={resource.name}>
                  <span>Deletes</span> {resource.name} <small>{named(resource)}</small>
                </li>
              ))}
            </ul>
          )}
          {changes.added.length > 0 && (
            <ul className="w-update-list">
              {changes.added.map((resource) => (
                <li key={resource.name}>
                  <span>Adds</span> {resource.name} <small>{named(resource)}</small>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {lost.length > 0 && (
        <div className={`w-update-consent${showMissing && !isAccepted ? ' is-wrong' : ''}`}>
          <Checkbox
            checked={isAccepted}
            disabled={isLocked}
            id={`${FIELD.removals}${idSuffix}`}
            label={`Delete ${lost.map((resource) => resource.name).join(', ')} and ${lost.length === 1 ? 'its' : 'their'} data`}
            onChange={(event) => onAccept(event.target.checked)}
          />
        </div>
      )}
    </div>
  );
}

/** Whether the update deletes data, so the page asks for a tick first. */
export const deletesData = (target: WizardState['deployTarget'], resources: ConfigResources): boolean =>
  target?.status === 'updateable' &&
  (stackChanges(target, resources)?.removed.some((resource) => resource.holdsData) ?? false);
