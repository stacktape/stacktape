import { IconButton } from '@stacktape/ui-react/icon-button';
import { BiCheck, BiCopy } from 'react-icons/bi';
import type { CodeBlockProps } from '../../build/code-block';

export type RenderedTab = { label: string; lang: string; code: string; html: string; popups?: string[] };

// A single example labelled with a file name (`stacktape.ts`) shows that name the way a tab strip shows its tabs.
const isFileName = (label: string) => /^[\w./-]+\.\w+$/.test(label);

const CopyButton = () => (
  <IconButton
    className="copy-button"
    label="Copy code"
    icon={
      <>
        <BiCopy size={18} />
        <BiCheck size={18} />
      </>
    }
  />
);

// Static in MDX. The API reference also renders this markup when a reader selects a property. An example with tabs or a
// file name carries Copy at the end of that bar; a bare example keeps it in its own column beside the code, so the
// button never covers a command.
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
  const fileName = tabs.length === 1 && isFileName(tabs[0].label) ? tabs[0].label : undefined;
  const hasBar = tabs.length > 1 || fileName !== undefined;
  return (
    <div className={wide ? 'docs-code stp-wide' : 'docs-code'}>
      {hasBar && (
        <div className="stp-code-bar">
          {fileName ? (
            <span className="stp-code-file">{fileName}</span>
          ) : (
            <fieldset className="stp-tab-container" aria-label="Code example">
              {tabs.map(({ label }, index) => (
                <button
                  type="button"
                  className={`stp-tab-button${index === 0 ? ' is-active' : ''}`}
                  key={label}
                  aria-pressed={index === 0}
                  data-code-tab={index}
                >
                  {label}
                </button>
              ))}
            </fieldset>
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
