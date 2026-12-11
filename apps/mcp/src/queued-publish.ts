import type { QueuedPublishResult } from './client-types.js';

function headline(result: QueuedPublishResult): string {
  if (result.replayed === true) {
    return `Already queued for ${result.provider} with this idempotencyKey (replayed, nothing new was queued): post ${result.slot.id} has status ${result.slot.status}. `;
  }
  return `Queued for ${result.provider}: post ${result.slot.id} is due now (status ${result.slot.status}). `;
}

export function queuedPublishText(result: QueuedPublishResult): string {
  return (
    headline(result) +
    `It publishes in the background, so nothing is live yet: poll posts (action: get, id: ${result.slot.id}) until its status is published or failed, and read the per-account results and links there.\n` +
    JSON.stringify(result)
  );
}
