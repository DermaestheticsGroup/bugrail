import { expect, test } from 'bun:test';
import { NextRequest } from 'next/server';
import { proxy } from '../proxy';

const get = (path: string, cookie?: string) => proxy(new NextRequest(`https://bugrail.test${path}`, cookie ? { headers: { cookie } } : undefined));

test('a page load without a session goes to the app login, never to a browser password prompt', () => {
  const r = get('/w/ws-1/bugs');
  expect(r.status).toBe(307);
  expect(r.headers.get('location')).toBe('https://bugrail.test/login');
  expect(r.headers.get('www-authenticate')).toBeNull();
});

test('a page load with a session cookie passes', () => {
  const r = get('/', 'bugrail_session=x');
  expect(r.headers.get('location')).toBeNull();
  expect(r.headers.get('x-middleware-next')).toBe('1');
});
