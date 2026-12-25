import { describe, it, expect, vi } from 'vitest';
import { createSourcesManager, safeSourceUrl, safeIcon } from '../alcoia/src/shared/sources.js';

const row = { id: 's1', type: 'link', title: 'T', body: 'B', url: 'https://example.org/a', sourceName: 'example.org', license: '', checkedOn: '2026-12-20T00:00:00Z' };
const make = (reply, session = { token: 'tok' }) => {
  const fetchImpl = vi.fn(async () => reply);
  return { fetchImpl, m: createSourcesManager({ fetchImpl, getSession: async () => session, sourcesUrl: 'https://api.test/sources/for' }) };
};

describe('sources manager', () => {
  it('asks once per paragraph and kind, and sends the hash and the kind only', async () => {
    const { m, fetchImpl } = make({ ok: true, json: async () => ({ sources: [row] }) });
    expect(await m.forUnit('k_1', 'repair')).toEqual([{ ...row, icon: null, checkedOn: '2026-12-20' }]);
    await m.forUnit('k_1', 'repair');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.test/sources/for/k_1?kind=wrong_idea');
    await m.forUnit('k_1', 'explain');
    expect(fetchImpl.mock.calls[1][0]).toContain('kind=hard');
  });
  it('gives nothing, and never throws, without a session, on an error or for a malformed row', async () => {
    expect(await make({ ok: true, json: async () => ({ sources: [row] }) }, null).m.forUnit('k', 'x')).toEqual([]);
    expect(await make({ ok: false }).m.forUnit('k', 'x')).toEqual([]);
    expect(await make({ ok: true, json: async () => { throw new Error('x'); } }).m.forUnit('k', 'x')).toEqual([]);
    expect(await make({ ok: true, json: async () => ({ sources: [{ ...row, type: 'other' }, { ...row, body: '', url: 'http://plain.example' }] }) }).m.forUnit('k', 'x')).toEqual([]);
  });
  it('takes an icon only as small image data', () => {
    expect(safeIcon('data:image/png;base64,AAAA')).toBeTruthy();
    for (const bad of ['https://a.example/favicon.ico', 'data:image/svg+xml;base64,AAAA', 'data:text/html;base64,AAAA', null]) expect(safeIcon(bad)).toBeNull();
  });
  it('links only to https pages', () => {
    for (const bad of ['javascript:alert(1)', 'http://a.example', 'https://u:p@a.example', '', null]) expect(safeSourceUrl(bad)).toBeNull();
  });
});
