import { describe, expect, test } from 'bun:test';
import { kvBlobs, parseDump, parseSshCommand, plain } from '../lib/migrate/dump';

describe('parseSshCommand', () => {
  test('splits a plain ssh command', () => {
    expect(parseSshCommand(' ssh -p 22 me@host ')).toEqual({ bin: 'ssh', args: ['-p', '22', 'me@host'] });
  });
  test('refuses anything a shell would interpret', () => {
    for (const bad of ['scp a b', 'ssh', 'ssh h; rm x', 'ssh "h"', 'ssh $(id)', 'ssh h | cat']) expect(() => parseSshCommand(bad)).toThrow();
  });
});

describe('parseDump', () => {
  const good = ['{"c":"kv_store","d":{"_id":"a"}}', '{"c":"kv_store","end":1}', '{"c":"empty","end":0}', '{"done":2}'];
  test('groups documents by collection', () => {
    const m = parseDump(good.join('\n'));
    expect([...m.keys()]).toEqual(['kv_store', 'empty']);
    expect(m.get('kv_store')).toEqual([{ _id: 'a' }]);
  });
  test('a cut stream is an error, never a short dump', () => {
    expect(() => parseDump(good.slice(0, 3).join('\n'))).toThrow(/truncated/);
    expect(() => parseDump(good.slice(1).join('\n'))).toThrow(/got 0 of 1/);
    expect(() => parseDump([good[0], '{"done":0}'].join('\n'))).not.toThrow(); // no end marker is caught by the count below
    expect(() => parseDump(['{"c":"../x","d":{}}', '{"done":0}'].join('\n'))).toThrow(/collection name/);
  });
});

test('extended JSON becomes plain JSON', () => {
  expect(plain({ n: { $numberInt: '3' }, l: [{ $numberLong: '4' }], d: { $date: { $numberLong: '0' } }, s: 'x', z: null })).toEqual({ n: 3, l: [4], d: '1970-01-01T00:00:00.000Z', s: 'x', z: null });
  expect(kvBlobs([{ _id: 'qa_bugs', value: [{ n: { $numberDouble: '1.5' } }] }])).toEqual({ qa_bugs: [{ n: 1.5 }] });
});
