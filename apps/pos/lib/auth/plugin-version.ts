import { fetchWithDeadline } from '../online/fetch-with-deadline';

// Unlike v2's 2.0 minimum, this app supports WCPOS Free 1.10 (see site.ts).
export const MINIMUM_WCPOS_PLUGIN_VERSION = '1.10.0';

export function isPluginOutdated(index: unknown): boolean {
  if (!index || typeof index !== 'object' || !('namespaces' in index) || !Array.isArray(index.namespaces)) return false;
  if (!index.namespaces.some(name => typeof name === 'string' && name.startsWith('wcpos/'))) return false;
  // A current plugin can list only wcpos/v1 and omit its version if WordPress never sees ?wcpos=1.
  if (!('wcpos_version' in index) || typeof index.wcpos_version !== 'string') return false;
  const version = /^v?(\d+)\.(\d+)(?=[.+-]|$)/.exec(index.wcpos_version.trim());
  if (!version) return false;
  const [major, minor] = MINIMUM_WCPOS_PLUGIN_VERSION.split('.').map(Number);
  return Number(version[1]) < major || (Number(version[1]) === major && Number(version[2]) < minor);
}

export async function readPluginOutdated(wpApiUrl: string): Promise<boolean | undefined> {
  try {
    // Old plugins may refuse the cross-origin preflight that custom headers would trigger.
    const response = await fetchWithDeadline(`${wpApiUrl}/?wcpos=1&_fields=namespaces,wcpos_version&_wcpos_nocache=${Date.now()}`);
    if (!response.ok) return undefined;
    const index = await response.json();
    return Array.isArray(index?.namespaces) ? isPluginOutdated(index) : undefined;
  } catch {
    return undefined;
  }
}
