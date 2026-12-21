import { EventEmitter } from 'node:events';

export type NightWatchStreamEventType =
  | 'connected'
  | 'scan.progress'
  | 'agent.log'
  | 'workflow.stage'
  | 'recovery.event'
  | 'sonarqube.status'
  | 'pr.created'
  | 'task.updated'
  | 'notification.created';

export interface NightWatchStreamEvent {
  type: NightWatchStreamEventType;
  timestamp: string;
  userId: string;
  payload: Record<string, unknown>;
}

const globalBus = globalThis as typeof globalThis & {
  __nightwatchEventEmitter?: EventEmitter;
  __nightwatchRecentEvents?: NightWatchStreamEvent[];
};

const emitter = (globalBus.__nightwatchEventEmitter ??= new EventEmitter());
emitter.setMaxListeners(200);
const recentEvents = (globalBus.__nightwatchRecentEvents ??= []);

export function emitNightWatchEvent(
  userId: string,
  type: NightWatchStreamEventType,
  payload: Record<string, unknown>,
): NightWatchStreamEvent {
  const event: NightWatchStreamEvent = {
    type,
    timestamp: new Date().toISOString(),
    userId,
    payload,
  };
  recentEvents.push(event);
  if (recentEvents.length > 250) {
    recentEvents.splice(0, recentEvents.length - 250);
  }
  emitter.emit(`user:${userId}`, event);
  return event;
}

export function subscribeUserEvents(
  userId: string,
  listener: (event: NightWatchStreamEvent) => void,
): () => void {
  const channel = `user:${userId}`;
  emitter.on(channel, listener);
  return () => {
    emitter.off(channel, listener);
  };
}

export function getRecentUserEvents(userId: string, limit = 50): NightWatchStreamEvent[] {
  return recentEvents.filter((e) => e.userId === userId).slice(-limit);
}
