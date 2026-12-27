const RAW_API_URL = (import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '');
const RAW_WS_URL = (import.meta.env.VITE_WS_URL || '').trim().replace(/\/+$/, '');

export function apiUrl(path: string): string {
  if (!RAW_API_URL) return path;
  return `${RAW_API_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

export function wsUrl(pathWithQuery: string): string {
  const normalized = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
  if (RAW_WS_URL) {
    return `${RAW_WS_URL}${normalized}`;
  }
  if (RAW_API_URL) {
    const wsBase = RAW_API_URL.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    return `${wsBase}${normalized}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${normalized}`;
}
