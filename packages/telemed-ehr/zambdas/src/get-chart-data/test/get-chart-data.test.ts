import { afterEach, describe, expect, it, vi } from 'vitest';
import { Secrets } from '../../types';
import { captureConsole } from '../../test/capture-console';

const CLIENT_SECRET = 'placeholder-auth0-client-secret';
const SENDGRID_KEY = 'placeholder-sendgrid-api-key';
const SERVICE_ACCESS_TOKEN = 'placeholder-service-access-token';
const ENCOUNTER_ID = 'enc-chart-1';

const nodeFetchMock = vi.fn();

vi.mock('node-fetch', () => ({
  default: (...args: unknown[]) => nodeFetchMock(...args),
}));

function secrets(): Secrets {
  return {
    AUTH0_ENDPOINT: 'https://auth.example.test/oauth/token',
    URGENT_CARE_AUTH0_CLIENT: 'placeholder-auth0-client-id',
    URGENT_CARE_AUTH0_SECRET: CLIENT_SECRET,
    AUTH0_AUDIENCE: 'https://audience.example.test',
    FHIR_API: 'https://fhir.example.test/r4',
    PROJECT_API: 'https://project.example.test/v1',
    ENVIRONMENT: 'test',
    SENDGRID_API_KEY: SENDGRID_KEY,
  };
}

describe('get chart data', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    nodeFetchMock.mockReset();
    globalThis.fetch = originalFetch;
    vi.resetModules();
  });

  it('does not write the request secrets to function logs', async () => {
    nodeFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: SERVICE_ACCESS_TOKEN }),
    });
    globalThis.fetch = vi.fn(async () => {
      throw new Error('upstream unavailable');
    }) as typeof fetch;

    const { index } = await import('../index');
    const logs = captureConsole();
    try {
      const result = await index({
        headers: null,
        body: JSON.stringify({ encounterId: ENCOUNTER_ID }),
        secrets: secrets(),
      });

      expect(result.statusCode).toBe(500);
      const logged = logs.text();
      expect(logged).not.toContain(CLIENT_SECRET);
      expect(logged).not.toContain(SENDGRID_KEY);
      expect(logged).not.toContain(SERVICE_ACCESS_TOKEN);
    } finally {
      logs.restore();
    }
  });
});
