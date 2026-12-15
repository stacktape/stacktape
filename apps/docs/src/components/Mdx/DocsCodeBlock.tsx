import { CopyAnnouncement, CopyStateIcon } from '@stacktape/ui-react/copy-button';
import { IconButton } from '@stacktape/ui-react/icon-button';
import { Tabs } from '@stacktape/ui-react/tabs';
import type { CodeBlockProps } from '../../build/code-block';

export type RenderedTab = { label: string; lang: string; code: string; html: string; popups?: string[] };

// A single example labelled with a file name (`stacktape.ts`), or a config YAML cannot express, shows its label the way a
// tab strip shows its tabs.
const isShownAlone = (label: string) => /^[\w./-]+\.\w+$/.test(label) || label === 'TypeScript only';

/** A config in both languages: the reader's choice applies to every such example (`code-block-client.ts`). */
const isConfigInBoth = (tabs: RenderedTab[]) =>
  tabs.length === 2 && tabs[0].label === 'TypeScript' && tabs[1].label === 'YAML';

/**
 * The Console's copy icon (`@stacktape/ui-react` `CopyIconButton`): it turns into a check mark once the code is on the
 * clipboard. Drawn static; `code-block-client.ts` copies and sets its state.
 */
const CopyButton = () => (
  <>
    <IconButton
      className="copy-button"
      icon={<CopyStateIcon state="idle" />}
      label="Copy code"
      size={28}
      variant="plain"
    />
    <CopyAnnouncement state="idle" />
  </>
);

// Static in MDX. The API reference also renders this markup when a reader selects a property. An example with tabs or a
// file name carries Copy at the end of that bar; a bare example keeps it in its own column beside the code, so the
// button never covers a line. Copy shows while the pointer is over the example or it has focus, and always on touch.
// Its tabs are the shared tabs, drawn static; the same script switches them.
export default function DocsCodeBlock({
  tabs,
  configExample,
  intellisense,
  wide
}: {
  tabs: RenderedTab[];
  configExample?: CodeBlockProps['configExample'];
  intellisense?: boolean;
  wide?: boolean;
}) {
  const onlyLabel = tabs.length === 1 && isShownAlone(tabs[0].label) ? tabs[0].label : undefined;
  const hasBar = tabs.length > 1 || onlyLabel !== undefined;
  return (
    <div
      className={wide ? 'docs-code stp-wide' : 'docs-code'}
      data-config-languages={isConfigInBoth(tabs) || undefined}
    >
      {hasBar && (
        <div className="stp-code-bar">
          {onlyLabel ? (
            <span className="stp-code-file">{onlyLabel}</span>
          ) : (
            <Tabs
              appearance="underline"
              ariaLabel="Code example"
              className="stp-doc-tabs stp-code-tabs"
              size="small"
              tabs={tabs.map(({ label }, index) => ({ label, value: index }))}
              value={0}
              width="fill"
            />
          )}
          <CopyButton />
        </div>
      )}
      <div className="stacktape-code-block-shell stp-box">
        {!hasBar && <CopyButton />}
        {tabs.map(({ label, lang, html, code, popups }, index) => (
          <div
            className="stacktape-code-block stp-pretty-scrollbar"
            key={label}
            aria-hidden={index !== 0}
            data-language={lang}
            data-config-example={configExample}
            data-intellisense={intellisense || undefined}
            data-code={code}
          >
            <div dangerouslySetInnerHTML={{ __html: html }} />
            {popups?.map((popup) => (
              <template key={popup} dangerouslySetInnerHTML={{ __html: popup }} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
