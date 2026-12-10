import http from 'k6/http';
import { check, fail } from 'k6';

const BASE = 'http://127.0.0.1:3000';
const STOCK_ID = '10000000-0000-4000-8000-000000000001';
const REPLAY_ID = '10000000-0000-4000-8000-000000000002';
const ATTEMPTS = 10;

export const options = {
  scenarios: { checkout: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '30s' } },
  batch: ATTEMPTS,
  batchPerHost: ATTEMPTS,
  thresholds: {
    checks: ['rate==1'],
    http_req_failed: ['rate==0'],
    'http_req_duration{phase:stock}': ['p(95)<3000'],
    'http_req_duration{phase:replay}': ['p(95)<3000'],
  },
};

function json(response, selector) {
  try { return response.json(selector); } catch { return undefined; }
}

function requireCheck(value, name, predicate) {
  if (!check(value, { [name]: predicate })) fail(name);
}

export function setup() {
  if (__ENV.DISPOSABLE_CHECKOUT !== 'yes') {
    fail('Requires a fresh disposable stack seeded with the two benchmark products');
  }
  // Fixed fixtures and an unused account prevent accidentally repeating this write workload.
  for (const [id, sku, stock] of [[STOCK_ID, 'BENCH-STOCK', 4], [REPLAY_ID, 'BENCH-REPLAY', 5]]) {
    const product = http.get(BASE + '/api/products/' + id, { redirects: 0 });
    requireCheck(product, 'fixture ' + sku + ' has its original stock', r =>
      r.status === 200 && json(r, 'data.sku') === sku && json(r, 'data.stock') === stock);
  }
  const registered = http.post(BASE + '/api/auth/register', JSON.stringify({
    name: 'Checkout benchmark', email: 'checkout-benchmark@example.com',
    password: 'benchmark-local-only-password'
  }), { headers: { 'Content-Type': 'application/json' }, redirects: 0 });
  requireCheck(registered, 'fresh benchmark customer', r =>
    r.status === 201 && typeof json(r, 'token') === 'string');
  return { token: json(registered, 'token') };
}

function orders(token, productId, phase, keyFor, expectedStatuses) {
  return http.batch(Array.from({ length: ATTEMPTS }, (_, i) => ({
    method: 'POST', url: BASE + '/api/orders',
    body: JSON.stringify({ items: [{ productId, quantity: 1 }] }),
    params: {
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token,
        'Idempotency-Key': keyFor(i) },
      tags: { phase }, redirects: 0, timeout: '10s',
      responseCallback: expectedStatuses,
    },
  })));
}

export default function ({ token }) {
  const race = orders(token, STOCK_ID, 'stock', i => 'bench-stock-' + i,
    http.expectedStatuses(201, 409));
  const successes = race.filter(r => r.status === 201);
  const conflicts = race.filter(r => r.status === 409 && json(r, 'error.code') === 'INSUFFICIENT_STOCK');
  const ids = successes.map(r => json(r, 'data.id'));
  check(race, {
    'four independent purchases succeed': () => successes.length === 4,
    'six requests receive insufficient stock': () => conflicts.length === 6,
    'successful orders are distinct': () => ids.every(id => typeof id === 'string') && new Set(ids).size === 4,
  });

  const retries = orders(token, REPLAY_ID, 'replay', () => 'bench-shared-key',
    http.expectedStatuses(201));
  const replayIds = retries.map(r => json(r, 'data.id'));
  check(retries, {
    'all ten replays return HTTP 201': rs => rs.every(r => r.status === 201),
    'all ten responses reference one order': () =>
      replayIds.every(id => typeof id === 'string' && id === replayIds[0]),
  });

  const stock = http.get(BASE + '/api/products/' + STOCK_ID, { redirects: 0 });
  const replay = http.get(BASE + '/api/products/' + REPLAY_ID, { redirects: 0 });
  const history = http.get(BASE + '/api/orders?limit=20', {
    headers: { Authorization: 'Bearer ' + token }, redirects: 0,
  });
  check(stock, { 'contended product stock is zero': r => r.status === 200 && json(r, 'data.stock') === 0 });
  check(replay, { 'replay product loses only one unit': r => r.status === 200 && json(r, 'data.stock') === 4 });
  check(history, {
    'customer has exactly five persisted orders': r => r.status === 200 && json(r, 'meta.total') === 5,
    'persisted IDs match checkout responses': r => {
      const rows = json(r, 'data');
      const expected = new Set([...ids, replayIds[0]]);
      return Array.isArray(rows) && rows.length === 5 && expected.size === 5 &&
        rows.every(order => expected.has(order.id) && order.status === 'PLACED');
    },
  });
}
