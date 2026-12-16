import { CopyAnnouncement, CopyStateIcon } from '@stacktape/ui-react/copy-button';
import { IconButton } from '@stacktape/ui-react/icon-button';

/** The docs' Copy button, drawn static: `components/Mdx/code-block-client.ts` copies `data-code` and sets its state. */
export default function TerminalCopy({ label }: { label: string }) {
  return (
    <>
      <IconButton
        className="copy-button"
        icon={<CopyStateIcon state="idle" />}
        label={label}
        size={28}
        variant="plain"
      />
      <CopyAnnouncement state="idle" />
    </>
  );
}
