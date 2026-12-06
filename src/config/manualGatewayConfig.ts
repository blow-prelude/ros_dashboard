export const MANUAL_GATEWAY_CONFIG = {
  storageKey: 'ros.console.manualGateways.v1',
  nameMaxLength: 48,
  hostMaxLength: 253,
  pathMaxLength: 256,
} as const;

export const MANUAL_GATEWAY_PROTOCOLS = [
  { id: 'ws', label: 'WS' },
  { id: 'wss', label: 'WSS（TLS）' },
] as const;
