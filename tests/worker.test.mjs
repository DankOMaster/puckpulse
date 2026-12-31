import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerHandler } from '../worker/index.js';

test('Worker health endpoint returns 200 with strict security headers', async () => {
  const worker = createWorkerHandler();
  const res = await worker.fetch(new Request('https://puckpulse.app/api/health'), {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
  assert.ok(res.headers.get('Content-Security-Policy').includes("font-src 'self'"));
  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.equal(json.service, 'puckpulse');
});

test('Worker validates date and player ID inputs strictly', async () => {
  const worker = createWorkerHandler();
  const badDate = await worker.fetch(
    new Request('https://puckpulse.app/api/board?date=not-a-date'),
    {}
  );
  assert.equal(badDate.status, 400);

  const badPlayer = await worker.fetch(
    new Request('https://puckpulse.app/api/player/abc;DROP'),
    {}
  );
  assert.equal(badPlayer.status, 400);

  const emptyPost = await worker.fetch(
    new Request('https://puckpulse.app/api/custom-board', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ list1: '', list2: '', list3: '' }),
    }),
    {}
  );
  assert.equal(emptyPost.status, 400);
});

test('Worker enforces per-IP rate limiting and returns 429 with Retry-After', async () => {
  const worker = createWorkerHandler({
    getRateLimit: { maxRequests: 2, windowMs: 60_000 },
  });

  const req = () =>
    new Request('https://puckpulse.app/api/health', {
      headers: { 'CF-Connecting-IP': '203.0.113.10' },
    });

  assert.equal((await worker.fetch(req(), {})).status, 200);
  assert.equal((await worker.fetch(req(), {})).status, 200);
  const blocked = await worker.fetch(req(), {});
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('Retry-After')) >= 1);
});

test('Worker sample preview mode computes a complete 3-list board with zero network calls', async () => {
  const worker = createWorkerHandler({
    fetcher: async () => {
      throw new Error('Should not hit network in sample preview');
    },
  });

  const res = await worker.fetch(
    new Request('https://puckpulse.app/api/board?preview=sample'),
    {}
  );
  assert.equal(res.status, 200);
  const board = await res.json();
  assert.equal(board.source, 'sample-preview');
  assert.ok(board.lists[1].length >= 3);
  assert.ok(board.lists[2].length >= 2);
  assert.ok(board.lists[3].length >= 2);
  assert.ok(board.recommendedTicket[1].injury.severity === 'HEALTHY');
  assert.ok(board.warnings.some((w) => w.severity === 'OUT'));
});
