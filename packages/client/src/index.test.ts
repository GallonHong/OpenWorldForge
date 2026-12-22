import { describe, expect, it, vi } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import { invoke, isTauri } from '@tauri-apps/api/core';
import fixture from '../../../contracts/bootstrap.example.json';
import schema from '../../../contracts/bootstrap.schema.json';
import { connect, parseBootstrap } from './index';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));
const validate = new Ajv2020().compile(schema);

describe('bootstrap v1', () => {
  it('agrees with JSON Schema on valid and incompatible payloads', () => {
    expect(validate(fixture)).toBe(true);
    expect(parseBootstrap(fixture)).toEqual(fixture);
    for (const invalid of [
      null,
      {},
      { ...fixture, pageEdge: 32 },
      { ...fixture, engineVersion: 'dev' },
      { ...fixture, protocolVersion: 0 },
      { ...fixture, extra: true },
    ]) {
      expect(validate(invalid)).toBe(false);
      expect(() => parseBootstrap(invalid)).toThrow();
    }
  });
  it('marks the browser transport explicitly', async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    expect(await connect()).toEqual({ source: 'fixture', info: fixture });
    expect(invoke).not.toHaveBeenCalled();
  });
  it('keeps a failed native handshake visible', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockRejectedValueOnce(new Error('IPC error'));
    await expect(connect()).rejects.toThrow('IPC error');
    expect(invoke).toHaveBeenCalledWith('bootstrap');
  });
});
