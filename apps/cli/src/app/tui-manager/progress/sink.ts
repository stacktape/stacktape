import { operationSession, type DeploymentPhase } from '@application-services/operation-manager';
import { stripAnsi } from '../format/text';
import type { TuiDeploymentHeader, TuiMessageType } from '../types';
import { tuiState } from './state';

/**
 * Event text entering TuiState must be plain: OpenTUI measures embedded ANSI
 * escapes as visible cells, so a `makeBold` inside a message shifts the
 * right-aligned duration rail. OpenTUI applies its own styling instead.
 */
const plainText = (text: string | undefined): string | undefined => (text === undefined ? undefined : stripAnsi(text));

export class TuiStateSink {
  getState = () => tuiState.getState();

  reset = () => {
    tuiState.reset();
  };

  setHeader = (header: TuiDeploymentHeader) => {
    const currentHeader = tuiState.getState().header;
    const isDuplicateHeader =
      currentHeader?.action === header.action &&
      currentHeader?.projectName === header.projectName &&
      currentHeader?.stageName === header.stageName &&
      currentHeader?.region === header.region &&
      currentHeader?.subtitle === header.subtitle;
    if (isDuplicateHeader) return false;
    tuiState.setHeader(header);
    return true;
  };

  setPhase = (phase: DeploymentPhase) => tuiState.setCurrentPhase(phase);

  finishPhase = () => tuiState.finishCurrentPhase();

  addMessage = (type: TuiMessageType, message: string) => {
    operationSession.message(type, plainText(message)!, 'cli');
  };

  markAllRunningAsErrored = () => {
    tuiState.markAllRunningAsErrored();
  };

  flushRunningEventsAsErrored = () => {
    tuiState.markAllRunningAsErrored();
  };
}
