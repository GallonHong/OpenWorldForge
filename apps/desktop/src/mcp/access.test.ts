import { afterEach, expect, it, vi } from 'vitest';
import { clientConfig, mcpAccess, reportMcp } from './access';

const info = (port: number) => ({
  port,
  expiresAt: Date.now() + 60000,
  secret: 'fake-only-' + port,
});
afterEach(() => {
  mcpAccess.current()?.revoke();
  vi.useRealTimers();
});

it('records activity only after an admitted request and ignores late events from the old studio', () => {
  const firstClose = vi.fn(),
    secondClose = vi.fn();
  const first = reportMcp('planning-preview', info(41000), firstClose);
  const firstGrant = mcpAccess.current()!;
  expect(firstGrant.lastRequest).toBeUndefined();
  expect(JSON.stringify(firstGrant)).not.toContain('fake-only');
  first.received();
  expect(mcpAccess.current()?.lastRequest).toBeGreaterThan(0);
  const second = reportMcp('extraction', info(41001), secondClose);
  expect(firstClose).toHaveBeenCalledTimes(1);
  expect(firstGrant.readSecret()).toBeUndefined();
  first.received();
  first.ended();
  firstGrant.revoke();
  expect(mcpAccess.current()?.domain).toBe('extraction');
  expect(mcpAccess.current()?.lastRequest).toBeUndefined();
  second.received();
  const active = mcpAccess.current()!;
  active.revoke();
  active.revoke();
  second.ended();
  expect(secondClose).toHaveBeenCalledTimes(1);
  expect(mcpAccess.current()).toBeUndefined();
});

it('cannot copy an expired key even when background timers are delayed', () => {
  vi.useFakeTimers();
  const grant = info(41002);
  const record = reportMcp('planning-draft', grant, vi.fn());
  expect(mcpAccess.current()?.readSecret()).toBe(grant.secret);
  vi.setSystemTime(grant.expiresAt);
  record.received();
  expect(mcpAccess.current()?.readSecret()).toBeUndefined();
  expect(mcpAccess.current()?.lastRequest).toBeUndefined();
});

it.each(['planning-draft', 'planning-preview', 'extraction'] as const)(
  'formats the standard local adapter for %s',
  (domain) => {
    const cred = info(41003);
    reportMcp(domain, cred, vi.fn());
    const json = JSON.parse(clientConfig(mcpAccess.current()!, cred.secret));
    const adapter = json.mcpServers[domain === 'extraction' ? 'owf-extraction' : 'owf-planning'];
    expect(adapter.command).toBe('node');
    expect(adapter.args).toEqual(['tools/mcp/extraction34.mjs']);
    expect(adapter.env).toEqual({
      OWF_MCP_MODE: domain === 'extraction' ? 'guided' : 'planning',
      OWF_MCP_PORT: '41003',
      OWF_MCP_TOKEN: cred.secret,
    });
  },
);
