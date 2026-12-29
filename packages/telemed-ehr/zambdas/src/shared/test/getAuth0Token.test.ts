import { afterEach, describe, expect, it, vi } from 'vitest';
import { SecretsKeys } from '../secrets';
import { captureConsole } from '../../test/capture-console';

const AUTH0_ENDPOINT = 'https://auth.example.test/oauth/token';
const CLIENT_ID = 'placeholder-auth0-client-id';
const CLIENT_SECRET = 'placeholder-auth0-client-secret';
const AUDIENCE = 'https://audience.example.test';
const ISSUED_ACCESS_TOKEN = 'placeholder-service-access-token';

const fetchMock = vi.fn();

vi.mock('node-fetch', () => ({
  default: (...args: unknown[]) => fetchMock(...args),
}));

function machineSecrets(): Record<string, string> {
  return {
    [SecretsKeys.AUTH0_ENDPOINT]: AUTH0_ENDPOINT,
    [SecretsKeys.URGENT_CARE_AUTH0_CLIENT]: CLIENT_ID,
    [SecretsKeys.URGENT_CARE_AUTH0_SECRET]: CLIENT_SECRET,
    [SecretsKeys.AUTH0_AUDIENCE]: AUDIENCE,
  };
}

describe('getAuth0Token machine login', () => {
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllEnvs();
  });

  it('does not write the machine client secret to function logs', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: ISSUED_ACCESS_TOKEN }),
    });

    const { getAuth0Token } = await import('../getAuth0Token');
    const logs = captureConsole();
    try {
      const token = await getAuth0Token(machineSecrets());
      expect(token).toBe(ISSUED_ACCESS_TOKEN);

      const tokenRequest = fetchMock.mock.calls[0];
      expect(tokenRequest?.[0]).toBe(AUTH0_ENDPOINT);
      const requestBody = JSON.parse(String(tokenRequest?.[1]?.body));
      expect(requestBody).toMatchObject({
        grant_type: 'client_credentials',
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        audience: AUDIENCE,
      });

      const logged = logs.text();
      expect(logged).not.toContain(CLIENT_SECRET);
      expect(logged).not.toContain(ISSUED_ACCESS_TOKEN);
    } finally {
      logs.restore();
    }
  });

  it('does not write an environment machine client secret to function logs', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: ISSUED_ACCESS_TOKEN }),
    });
    vi.stubEnv(SecretsKeys.AUTH0_ENDPOINT, AUTH0_ENDPOINT);
    vi.stubEnv(SecretsKeys.URGENT_CARE_AUTH0_CLIENT, CLIENT_ID);
    vi.stubEnv(SecretsKeys.URGENT_CARE_AUTH0_SECRET, CLIENT_SECRET);
    vi.stubEnv(SecretsKeys.AUTH0_AUDIENCE, AUDIENCE);

    const { getAuth0Token } = await import('../getAuth0Token');
    const logs = captureConsole();
    try {
      await getAuth0Token(null);
      const logged = logs.text();
      expect(logged).not.toContain(CLIENT_SECRET);
      expect(logged).not.toContain(ISSUED_ACCESS_TOKEN);
    } finally {
      logs.restore();
    }
  });
});
