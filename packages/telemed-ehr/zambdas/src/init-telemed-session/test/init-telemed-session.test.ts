import { PUBLIC_EXTENSION_BASE_URL } from 'ehr-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Secrets } from '../../types';
import { captureConsole } from '../../test/capture-console';

const AUTH0_ENDPOINT = 'https://auth.example.test/oauth/token';
const FHIR_API = 'https://fhir.example.test/r4';
const PROJECT_API = 'https://project.example.test/v1';
const CLIENT_ID = 'placeholder-auth0-client-id';
const CLIENT_SECRET = 'placeholder-auth0-client-secret';
const SERVICE_ACCESS_TOKEN = 'placeholder-service-access-token';
const USER_BEARER_TOKEN = 'placeholder-user-bearer-token';
const VIDEO_JOIN_TOKEN = 'placeholder-video-join-token';
const APPOINTMENT_ID = 'appt-1';
const ENCOUNTER_ID = 'enc-1';
const USER_ID = 'user-1';
const PATIENT_ID = 'patient-1';
const PRACTITIONER_ID = 'prac-1';
const VIDEO_EXTENSION_URL = `${PUBLIC_EXTENSION_BASE_URL}/encounter-virtual-service-pre-release`;

const nodeFetchMock = vi.fn();

vi.mock('node-fetch', () => ({
  default: (...args: unknown[]) => nodeFetchMock(...args),
}));

function secrets(): Secrets {
  return {
    AUTH0_ENDPOINT,
    URGENT_CARE_AUTH0_CLIENT: CLIENT_ID,
    URGENT_CARE_AUTH0_SECRET: CLIENT_SECRET,
    AUTH0_AUDIENCE: 'https://audience.example.test',
    FHIR_API,
    PROJECT_API,
    ENVIRONMENT: 'test',
  };
}

function videoExtension(roomId?: string): {
  url: string;
  extension: Array<Record<string, unknown>>;
} {
  const extension: Array<Record<string, unknown>> = [
    {
      url: 'channelType',
      valueCoding: { code: 'twilio-video-group-rooms' },
    },
  ];
  if (roomId) {
    extension.push({ url: 'addressString', valueString: roomId });
  }
  return { url: VIDEO_EXTENSION_URL, extension };
}

function bundle(resources: Array<Record<string, unknown>>): Record<string, unknown> {
  return {
    resourceType: 'Bundle',
    type: 'searchset',
    entry: resources.map((resource) => ({ resource })),
  };
}

function jsonResponse(body: unknown, ok = true): { ok: boolean; statusText: string; json: () => Promise<unknown> } {
  return {
    ok,
    statusText: ok ? 'OK' : 'Error',
    json: async () => body,
  };
}

describe('init telemed session', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    nodeFetchMock.mockReset();
    globalThis.fetch = originalFetch;
  });

  it('does not write the service access token, visit video token, or machine secret to function logs', async () => {
    nodeFetchMock.mockResolvedValue(jsonResponse({ access_token: SERVICE_ACCESS_TOKEN }));

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`${FHIR_API}/Appointment`)) {
        return jsonResponse(
          bundle([
            {
              resourceType: 'Appointment',
              id: APPOINTMENT_ID,
              status: 'booked',
              participant: [{ actor: { reference: `Patient/${PATIENT_ID}` } }],
            },
            {
              resourceType: 'Encounter',
              id: ENCOUNTER_ID,
              status: 'arrived',
              appointment: [{ reference: `Appointment/${APPOINTMENT_ID}` }],
              statusHistory: [{ status: 'arrived', period: { start: '2020-01-01T00:00:00.000Z' } }],
              extension: [videoExtension()],
            },
          ]),
        ) as unknown as Response;
      }
      if (url.startsWith(`${FHIR_API}/RelatedPerson`)) {
        return jsonResponse(bundle([])) as unknown as Response;
      }
      if (url === `${PROJECT_API}/user/${USER_ID}`) {
        return jsonResponse({ id: USER_ID, profile: `Practitioner/${PRACTITIONER_ID}` }) as unknown as Response;
      }
      if (url === `${FHIR_API}/Practitioner/${PRACTITIONER_ID}`) {
        return jsonResponse({ resourceType: 'Practitioner', id: PRACTITIONER_ID }) as unknown as Response;
      }
      if (url === `${PROJECT_API}/telemed/room` && init?.method === 'POST') {
        return jsonResponse({
          encounter: {
            resourceType: 'Encounter',
            id: ENCOUNTER_ID,
            extension: [videoExtension('placeholder-video-room-id')],
          },
        }) as unknown as Response;
      }
      if (url.startsWith(`${PROJECT_API}/telemed/token`)) {
        const authorization = new Headers(init?.headers).get('Authorization');
        expect(authorization).toBe(`Bearer ${USER_BEARER_TOKEN}`);
        return jsonResponse({ token: VIDEO_JOIN_TOKEN }) as unknown as Response;
      }
      throw new Error(`unexpected fetch ${init?.method ?? 'GET'} ${url}`);
    }) as typeof fetch;

    const { index } = await import('../index');
    const logs = captureConsole();
    try {
      const result = await index({
        headers: { Authorization: `Bearer ${USER_BEARER_TOKEN}` },
        body: JSON.stringify({ appointmentId: APPOINTMENT_ID, userId: USER_ID }),
        secrets: secrets(),
      });

      expect(result.statusCode).toBe(200);
      const body = JSON.parse(result.body);
      expect(body.videoToken).toBe(VIDEO_JOIN_TOKEN);
      expect(body.encounterId).toBe(ENCOUNTER_ID);

      const authRequest = JSON.parse(String(nodeFetchMock.mock.calls[0]?.[1]?.body));
      expect(authRequest.client_secret).toBe(CLIENT_SECRET);

      const logged = logs.text();
      expect(logged).not.toContain(CLIENT_SECRET);
      expect(logged).not.toContain(SERVICE_ACCESS_TOKEN);
      expect(logged).not.toContain(VIDEO_JOIN_TOKEN);
      expect(logged).not.toContain(USER_BEARER_TOKEN);
    } finally {
      logs.restore();
    }
  });
});
