import { COPY_ICON_PATH } from '@stacktape/ui-react/copy-button/feedback';

// The Console's copy button icons, on a 24 px grid. The website copies at once, so it never shows `loading`.
export const COPY_ICON = {
  idle: COPY_ICON_PATH.idle,
  copied: COPY_ICON_PATH.copied,
  failed: COPY_ICON_PATH.failed
};

export async function copyCommand(command: string, text: Element | null | undefined) {
  try {
    await navigator.clipboard.writeText(command);
    return { state: 'copied', message: 'Copied to clipboard', duration: 1500 } as const;
  } catch {
    const selection = window.getSelection();
    if (text && selection) {
      const range = document.createRange();
      range.selectNodeContents(text);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    return {
      state: 'failed',
      message: 'Could not copy automatically. The command is selected, so press Ctrl+C or Cmd+C.',
      duration: 5000
    } as const;
  }
}
