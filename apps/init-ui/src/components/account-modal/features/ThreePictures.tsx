import { DrawingOf } from './drawings';
import { sceneOf, type FeaturesProps } from './scene';
import { PICTURES, type Drawing } from './words';

const ORDER: readonly Drawing[] = ['incident', 'preview', 'resource'];

/**
 * 2. Three small pictures, one per lead feature: the Console's incident, Stacktape's comment on a pull request, and a
 * resource's page with its actions, each cropped in a frame with its label and line. Stacked in a panel of their own,
 * three tiles in a row over the form.
 */
export function ThreePictures(props: FeaturesProps) {
  const scene = sceneOf(props);
  return (
    <ul className={`w-feat-tiles is-${props.density}`}>
      {ORDER.map((drawing) => (
        <li key={drawing}>
          <div className="w-feat-frame">
            <DrawingOf drawing={drawing} scene={scene} size="small" />
          </div>
          <strong>{PICTURES[drawing].label}</strong>
          <span>{PICTURES[drawing].line}</span>
        </li>
      ))}
    </ul>
  );
}
