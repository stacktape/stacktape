import { TbAlertTriangle, TbGitCommit, TbGitPullRequest } from 'react-icons/tb';
import type { FeaturesProps } from './scene';
import { AFTER } from './words';

const GLYPHS = [TbGitCommit, TbGitPullRequest, TbAlertTriangle];

/**
 * 6. What happens after this deploy, as three moments joined by a line: a push, a pull request, an error, each with its
 * glyph and what Stacktape does then. Down the panel of its own; across, over the form.
 */
export function AfterDeploy({ density }: Pick<FeaturesProps, 'density'>) {
  return (
    <section aria-label={AFTER.lead} className={`w-feat-after is-${density}`}>
      <p className="w-feat-after-lead">{AFTER.lead}</p>
      <ol>
        {AFTER.moments.map(({ moment, does }, index) => {
          const Glyph = GLYPHS[index]!;
          return (
            <li className={index === 2 ? 'is-bad' : undefined} key={moment}>
              <span aria-hidden className="w-feat-after-glyph">
                <Glyph />
              </span>
              <strong>{moment}</strong>
              <span>{does}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
