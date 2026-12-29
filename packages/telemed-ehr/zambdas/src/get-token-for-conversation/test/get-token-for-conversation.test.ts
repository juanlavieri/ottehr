import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APIGatewayProxyResult } from 'aws-lambda';
import { ZambdaInput } from '../../types';

const PROJECT_API = 'https://project.example.test/v1';

const secrets = {
  AUTH0_ENDPOINT: 'https://auth.example.test/oauth/token',
  AUTH0_AUDIENCE: 'https://api.example.test',
  URGENT_CARE_MESSAGING_M2M_CLIENT: 'messaging-client-placeholder',
  URGENT_CARE_MESSAGING_M2M_SECRET: 'messaging-secret-placeholder',
  PROJECT_API,
  ENVIRONMENT: 'local',
};

const userRoles: Record<string, string[]> = {
  'staff-token': ['Staff'],
  'provider-token': ['Provider'],
  'new-user-token': ['NewUser'],
  'front-desk-token': ['FrontDesk'],
  'deactivated-token': [],
};

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock('node-fetch', () => ({ default: fetchMock }));

async function fakeProjectApi(url: string, init?: { headers?: Record<string, string> }): Promise<Response> {
  const bearer = (init?.headers?.Authorization ?? init?.headers?.authorization ?? '').replace('Bearer ', '');
  const json = (status: number, body: unknown): Response =>
    ({ ok: status < 400, status, json: async () => body }) as Response;

  if (url === secrets.AUTH0_ENDPOINT) {
    return json(200, { access_token: 'machine-token' });
  }
  if (url === `${PROJECT_API}/user/me`) {
    return json(200, { id: bearer, roles: (userRoles[bearer] ?? []).map((name) => ({ name })) });
  }
  if (url === `${PROJECT_API}/messaging/conversation/token`) {
    return json(200, { token: `conversation-token-for-${bearer}` });
  }
  return json(404, {});
}

async function invoke(input: Partial<ZambdaInput>): Promise<APIGatewayProxyResult> {
  const { index } = await import('../index');
  return index({ headers: {}, body: null, secrets, ...input });
}

const asUser = (token: string, body: string | null = null): Partial<ZambdaInput> => ({
  headers: { Authorization: `Bearer ${token}` },
  body,
});

describe('get-token-for-conversation', () => {
  beforeEach(() => {
    vi.resetModules();
    fetchMock.mockReset();
    fetchMock.mockImplementation(fakeProjectApi);
    vi.stubGlobal('fetch', fetchMock);
  });

  it('returns a conversation token minted for the calling user', async () => {
    const result = await invoke(asUser('staff-token'));

    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ token: 'conversation-token-for-staff-token' });
    expect(fetchMock).toHaveBeenCalledWith(`${PROJECT_API}/messaging/conversation/token`, {
      headers: { Authorization: 'Bearer staff-token' },
    });
  });

  it('never authenticates as the messaging machine account', async () => {
    await invoke(asUser('staff-token', JSON.stringify({ conversationId: 'CH-other-conversation' })));

    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain(secrets.AUTH0_ENDPOINT);
  });

  it('does not reuse a token across callers on the same runtime', async () => {
    const first = await invoke(asUser('staff-token'));
    const second = await invoke(asUser('provider-token'));

    expect(JSON.parse(first.body).token).toBe('conversation-token-for-staff-token');
    expect(JSON.parse(second.body).token).toBe('conversation-token-for-provider-token');
  });

  it('rejects requests without a bearer token', async () => {
    const result = await invoke({ headers: {} });

    expect(result.statusCode).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['new-user-token', 'front-desk-token', 'deactivated-token'])(
    'rejects users without a messaging role (%s)',
    async (token) => {
      const result = await invoke(asUser(token));

      expect(result.statusCode).toBe(403);
      expect(result.body).not.toContain('conversation-token');
      expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain(`${PROJECT_API}/messaging/conversation/token`);
    },
  );
});
