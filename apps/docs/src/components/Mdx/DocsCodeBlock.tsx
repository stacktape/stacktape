import { IconButton } from '@stacktape/ui-react/icon-button';
import { BiCheck, BiCopy } from 'react-icons/bi';
import type { CodeBlockProps } from '../../build/code-block';

export type RenderedTab = { label: string; lang: string; code: string; html: string; popups?: string[] };

// Static in MDX. The API reference also renders this markup when a reader selects a property.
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
  return (
    <div className={wide ? 'docs-code stp-wide' : 'docs-code'}>
      {tabs.length > 1 && (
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
      <div className="stacktape-code-block-shell stp-box">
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
