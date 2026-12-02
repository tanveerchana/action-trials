import type { TrialContext } from '../types.js';

/** Wrap execute in place of your handler. Pass its normal AI SDK options unchanged. */
export function vercelObserver(
  context: TrialContext,
): (event: { content: readonly unknown[] }) => void {
  return ({ content }) => {
    for (const part of content) {
      if (
        !part ||
        typeof part !== 'object' ||
        !('type' in part) ||
        !('toolCallId' in part) ||
        typeof part.toolCallId !== 'string'
      )
        continue;
      if (part.type === 'tool-result') context.observe(part.toolCallId, 'success');
      if (part.type === 'tool-error') context.observe(part.toolCallId, 'error');
    }
  };
}
