import { getAuthToken } from './api';

export interface NightWatchSseEvent {
  event: string;
  data: Record<string, unknown>;
}

/**
 * Authenticated Server-Sent Events subscription using fetch + Authorization Bearer header
 * (never passes session tokens in URL query parameters).
 */
export function subscribeToNightWatchEvents(
  onEvent: (evt: NightWatchSseEvent) => void,
  onConnectionChange?: (connected: boolean) => void,
): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let retryTimer: number | null = null;
  let retryDelayMs = 1500;

  const connect = async () => {
    if (stopped) return;
    controller = new AbortController();
    const token = getAuthToken();

    try {
      const resp = await fetch('/api/events/stream', {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: 'include',
        signal: controller.signal,
      });

      if (!resp.ok || !resp.body) {
        onConnectionChange?.(false);
        scheduleReconnect();
        return;
      }

      onConnectionChange?.(true);
      retryDelayMs = 1500;

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = 'message';
      let dataLines: string[] = [];

      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.replace(/\r$/, '');
          if (line === '') {
            if (dataLines.length > 0) {
              const rawData = dataLines.join('\n');
              try {
                const parsed = JSON.parse(rawData) as Record<string, unknown>;
                const payload =
                  parsed['payload'] && typeof parsed['payload'] === 'object'
                    ? (parsed['payload'] as Record<string, unknown>)
                    : parsed;
                onEvent({ event: currentEvent, data: payload });
              } catch {
                // ignore non-JSON frames
              }
            }
            currentEvent = 'message';
            dataLines = [];
            continue;
          }

          if (line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }
      }

      onConnectionChange?.(false);
      scheduleReconnect();
    } catch {
      onConnectionChange?.(false);
      scheduleReconnect();
    }
  };

  const scheduleReconnect = () => {
    if (stopped) return;
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    const delay = retryDelayMs;
    retryDelayMs = Math.min(15_000, Math.round(retryDelayMs * 1.5));
    retryTimer = window.setTimeout(() => {
      void connect();
    }, delay);
  };

  void connect();

  return () => {
    stopped = true;
    controller?.abort();
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
    }
    onConnectionChange?.(false);
  };
}
