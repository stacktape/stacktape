import type { ComponentPropsWithoutRef } from 'react';

/** A Markdown table on a sheet that scrolls sideways inside itself when it is wider than the column. */
export function Table(props: ComponentPropsWithoutRef<'table'>) {
  return (
    <div className="stp-table">
      <table {...props} />
    </div>
  );
}
