import config from '@/site-config';

/** The quiet line under every page: who runs the docs, where the product lives, and whether Stacktape is up. */
export function Footer() {
  return (
    <footer className="docs-footer">
      <span>{config.metadata.copyright}</span>
      <a href="https://stacktape.com">stacktape.com</a>
      <a href="https://github.com/stacktape/stacktape" target="_blank" rel="noopener noreferrer">
        Open-source CLI (MIT)
      </a>
      <a href="mailto:info@stacktape.com">info@stacktape.com</a>
      <a className="docs-footer__end" href="https://status.stacktape.com" target="_blank" rel="noopener noreferrer">
        <span aria-hidden className="docs-footer__status brand-round" />
        System status
      </a>
    </footer>
  );
}
