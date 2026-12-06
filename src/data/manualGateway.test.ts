import { beforeEach, describe, expect, it } from 'vitest';
import {
  getManualGatewayConnectionError,
  getManualGatewayUrl,
  loadManualGatewayProfiles,
  saveManualGatewayProfiles,
  validateManualGateway,
  type ManualGatewayForm,
  type ManualGatewayProfile,
} from '@/data/manualGateway';

const form: ManualGatewayForm = {
  name: ' Cart 7 ', host: ' Robot-7.local ', port: '8765', domainId: '0', protocol: 'ws', path: '',
};
const gateway: ManualGatewayProfile = {
  id: 'cart-7', name: 'Cart 7', host: 'robot-7.local', port: 8765, domainId: 0, protocol: 'ws', path: '',
};

describe('manual gateway configuration', () => {
  beforeEach(() => localStorage.clear());

  it('normalizes a hostname and accepts explicit Domain zero', () => {
    expect(validateManualGateway(form, gateway.id)).toEqual({ profile: gateway });
    expect(getManualGatewayUrl(gateway)).toBe('ws://robot-7.local:8765/');
  });

  it('accepts bare IPv6 and a secure reverse-proxy path', () => {
    const result = validateManualGateway({ ...form, host: '::1', port: '443', domainId: '232', protocol: 'wss', path: '/api/foxglove/ws' }, gateway.id);
    expect(result).toEqual({ profile: { ...gateway, host: '[::1]', port: 443, domainId: 232, protocol: 'wss', path: '/api/foxglove/ws' } });
    if (result.profile) expect(getManualGatewayUrl(result.profile)).toBe('wss://[::1]:443/api/foxglove/ws');
  });

  it.each(['999.1.1.1', '127.1', '192.168.001.1', 'http://robot.local', 'user:secret@robot.local', 'robot.local:8765', '-robot.local'])('rejects malformed gateway host %s', (host) => {
    expect(validateManualGateway({ ...form, host }, gateway.id)).toMatchObject({ errors: { host: expect.any(String) } });
  });

  it.each([
    ['name', ''], ['port', '0'], ['port', '65536'], ['port', '1e3'],
    ['domainId', ''], ['domainId', '233'], ['domainId', '1.2'],
    ['path', '//other.local/ws'], ['path', '/ws?token=secret'], ['path', '/ws#fragment'], ['path', '/ws\\test'],
  ] as const)('rejects invalid %s value %s', (field, value) => {
    expect(validateManualGateway({ ...form, [field]: value }, gateway.id)).toMatchObject({ errors: { [field]: expect.any(String) } });
  });

  it('requires WSS on HTTPS for a non-loopback gateway and allows local development', () => {
    expect(getManualGatewayConnectionError(gateway, 'https:')).toMatch(/WSS/);
    expect(getManualGatewayConnectionError(gateway, 'http:')).toBeUndefined();
    expect(getManualGatewayConnectionError({ ...gateway, protocol: 'wss' }, 'https:')).toBeUndefined();
    expect(getManualGatewayConnectionError({ ...gateway, host: 'localhost' }, 'https:')).toBeUndefined();
    expect(getManualGatewayConnectionError({ ...gateway, host: '127.0.0.1' }, 'https:')).toBeUndefined();
  });

  it('remembers only validated endpoint fields and recovers from corrupted storage', () => {
    const untrusted = { ...gateway, token: 'private-token', password: 'private-password' };
    expect(saveManualGatewayProfiles([untrusted])).toBe(true);
    const [key] = Object.keys(localStorage);
    expect(localStorage.getItem(key)).not.toMatch(/private-(token|password)/);
    expect(loadManualGatewayProfiles()).toEqual([gateway]);
    localStorage.setItem(key, JSON.stringify([untrusted, { ...gateway, id: 'bad', path: '/ws?token=secret' }, gateway]));
    expect(loadManualGatewayProfiles()).toEqual([gateway]);
    localStorage.setItem(key, '{');
    expect(loadManualGatewayProfiles()).toEqual([]);
  });
});
