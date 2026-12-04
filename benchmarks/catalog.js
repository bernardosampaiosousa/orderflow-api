import http from 'k6/http';
import { check, sleep } from 'k6';

// Local, read-only smoke workload. Never point it at a shared service.
export const options = {
  vus: 5,
  duration: '20s',
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
    checks: ['rate>0.99'],
  },
};

export default function () {
  const responses = http.batch([
    ['GET', 'http://127.0.0.1:3000/health'],
    ['GET', 'http://127.0.0.1:3000/api/products?limit=20'],
  ]);
  check(responses[0], { 'database healthy': res => res.status === 200 });
  check(responses[1], { 'catalog available': res => res.status === 200 });
  sleep(1);
}
