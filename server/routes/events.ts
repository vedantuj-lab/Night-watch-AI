import { Router } from 'express';
import { requireAuth } from '../middleware/auth.ts';
import { getRecentUserEvents, subscribeUserEvents } from '../services/eventBus.ts';

const router = Router();
router.use(requireAuth);

router.get('/recent', (req, res) => {
  const events = getRecentUserEvents(req.user!.id, 50);
  res.json({ events });
});

router.get('/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (eventName: string, data: unknown) => {
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  send('connected', {
    type: 'connected',
    timestamp: new Date().toISOString(),
    payload: { message: 'NightWatch live event stream connected' },
  });

  const unsubscribe = subscribeUserEvents(req.user!.id, (evt) => {
    send(evt.type, evt);
  });

  const keepAlive = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 20_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

export default router;
