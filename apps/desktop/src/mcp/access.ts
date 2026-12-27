/** Only live, local bridge state. Never put credentials in persistence or diagnostics. */
export type McpDomain = 'planning-preview' | 'planning-draft' | 'extraction';
export type McpCredentials = { port: number; secret: string; expiresAt: number };
export type McpGrant = {
  domain: McpDomain;
  port: number;
  expiresAt: number;
  lastRequest?: number;
  readSecret(): string | undefined;
  revoke(): void;
};
const subscribers = new Set<() => void>();
let live: McpGrant | undefined;

function publish(grant?: McpGrant) {
  live = grant;
  for (const notify of subscribers) notify();
}

export const mcpAccess = {
  current: () => live,
  subscribe(notify: () => void) {
    subscribers.add(notify);
    return () => {
      subscribers.delete(notify);
    };
  },
};

// The native bridge accepts a single grant. Late replies and the previous
// workspace's cleanup must not affect the currently displayed permission.
export function reportMcp(domain: McpDomain, info: McpCredentials, close: () => void) {
  live?.revoke();
  const owns = () => live?.readSecret === readSecret;
  const readSecret = (): string | undefined =>
    owns() && info.expiresAt > Date.now() ? info.secret : undefined;
  publish({
    domain,
    port: info.port,
    expiresAt: info.expiresAt,
    readSecret,
    revoke() {
      if (!owns()) return;
      publish();
      close();
    },
  });
  return {
    received() {
      if (!owns() || !live || info.expiresAt <= Date.now()) return;
      publish({ ...live, lastRequest: Date.now() });
    },
    ended() {
      if (owns()) publish();
    },
  };
}

declare const __OWF_DEV_MCP_SCRIPT__: string;
export const devAdapter = typeof __OWF_DEV_MCP_SCRIPT__ === 'string' ? __OWF_DEV_MCP_SCRIPT__ : '';
export function clientConfig(grant: McpGrant, secret: string) {
  const mode = grant.domain === 'extraction' ? 'guided' : 'planning';
  return JSON.stringify(
    {
      mcpServers: {
        [mode === 'planning' ? 'owf-planning' : 'owf-extraction']: {
          command: 'node',
          args: [devAdapter || 'tools/mcp/extraction34.mjs'],
          env: { OWF_MCP_MODE: mode, OWF_MCP_PORT: String(grant.port), OWF_MCP_TOKEN: secret },
        },
      },
    },
    null,
    2,
  );
}
