import { Link } from '@/components/Mdx/Link';
import { UPGRADE_GUIDE_URL, V3_RELEASE } from '@/utils/v3-archive-routes';

/** Shown above the title of every v3 archive page. */
export function V3Banner({ v4Url }: { v4Url?: string }) {
  return (
    <aside aria-label="Version notice" className="stp-callout stp-callout--warning mt-0 mb-[28px]">
      <p className="stp-callout__title">Stacktape v3</p>
      <p className="m-0">
        <strong>This is the documentation for Stacktape v3</strong> ({V3_RELEASE}), which is no longer maintained.{' '}
        {v4Url ? <Link href={v4Url}>Read this page for v4</Link> : <Link href="/">Go to the v4 documentation</Link>} or
        follow the <Link href={UPGRADE_GUIDE_URL}>upgrade guide from v3 to v4</Link>.
      </p>
      <p className="mt-[8px] mb-0">
        The install commands on these pages now install v4. To keep using v3, pin the version, for example{' '}
        <code>npm install -g stacktape@{V3_RELEASE}</code>.
      </p>
    </aside>
  );
}
