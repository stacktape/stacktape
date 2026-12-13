import { Button } from '@stacktape/ui-react/button';
import { Component, type ReactNode } from 'react';

/**
 * Keeps a step that fails to draw from emptying the page: the header stays, so another step can be opened, and what
 * was decided so far is in the CLI, so a reload loses nothing.
 */
export class StepBoundary extends Component<{ children: ReactNode }, { error: Error | undefined }> {
  override state: { error: Error | undefined } = { error: undefined };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    return (
      <div className="w-broken" role="alert">
        <h1 className="w-title">Couldn&apos;t load this step</h1>
        <p className="w-lede">Your progress is kept while stacktape init runs. Reload, or open another step.</p>
        <p className="w-code w-broken-detail">{error.message}</p>
        <Button onClick={() => window.location.reload()} variant="primary">
          Reload page
        </Button>
      </div>
    );
  }
}
