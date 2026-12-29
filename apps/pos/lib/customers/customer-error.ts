import { ConnectorUnauthorizedError, CustomerServiceError } from '@tallyui/core';

/** Why the store did not search or save customers. A 403 is a signed-in cashier without the right: signing in again does not help. */
export function customerErrorMessage(cause: unknown, action: 'search' | 'save'): string {
  if (cause instanceof ConnectorUnauthorizedError) return cause.status === 403
    ? `You don't have permission to ${action} customers. An administrator can grant it in WP Admin > POS > Settings > Access.`
    : `Sign in again to ${action} customers`;
  if (cause instanceof CustomerServiceError && cause.code === 'invalid') return `The store refused: ${cause.message}`;
  return `Could not reach the store's customers: ${(cause as Error).message}`;
}
