import http from 'http';
import type { AddressInfo } from 'net';
import { Appointment, Encounter, Location, Practitioner } from 'fhir/r4';
import { afterEach, describe, expect, it } from 'vitest';
import { PROVIDER_RULES, STAFF_RULES } from '../../shared/accessPolicies';
import { AccessPolicyRule, accessPolicyAllows } from '../../shared/rolesUtils';
import { index } from '../index';

const VIDEO_EXTENSION_URL = 'https://extensions.fhir.zapehr.com/encounter-virtual-service-pre-release';
const ZAMBDA_INVOKE_RULE = { resource: ['Zambda:Function:*'], action: ['Zambda:InvokeFunction'], effect: 'Allow' };

const STAFF_TOKEN = 'placeholder-staff-token';
const PROVIDER_TOKEN = 'placeholder-provider-token';
const RESTRICTED_PROVIDER_TOKEN = 'placeholder-restricted-provider-token';
const M2M_TOKEN = 'placeholder-m2m-token';

const STAFF_USER_ID = 'user-staff';
const PROVIDER_USER_ID = 'user-provider';
const OTHER_PROVIDER_USER_ID = 'user-other-provider';
const RESTRICTED_PROVIDER_USER_ID = 'user-restricted-provider';

const PROVIDER_PRACTITIONER_ID = 'practitioner-provider';
const OTHER_PROVIDER_PRACTITIONER_ID = 'practitioner-other-provider';

const NY_APPOINTMENT_ID = 'appointment-ny';
const CA_APPOINTMENT_ID = 'appointment-ca';
const NO_LOCATION_APPOINTMENT_ID = 'appointment-no-location';
const NY_ENCOUNTER_ID = 'encounter-ny';

type TestUser = {
  id: string;
  name: string;
  email: string;
  profile: string;
  accessPolicy?: { rule: AccessPolicyRule[] };
  roles: { id: string; name: string }[];
};

type WriteCall = { method: string; path: string; body: { encounter?: Encounter } | undefined };

type FakeProjectApi = { baseUrl: string; writes: WriteCall[]; close: () => Promise<void> };

const roles = [
  { id: 'role-staff', name: 'Staff', accessPolicy: { rule: [...STAFF_RULES, ZAMBDA_INVOKE_RULE] } },
  { id: 'role-provider', name: 'Provider', accessPolicy: { rule: [...PROVIDER_RULES, ZAMBDA_INVOKE_RULE] } },
];

const user = (
  id: string,
  practitionerId: string,
  roleId: string,
  accessPolicy?: TestUser['accessPolicy'],
): TestUser => ({
  id,
  name: id,
  email: `${id}@example.com`,
  profile: `Practitioner/${practitionerId}`,
  accessPolicy,
  roles: roles.filter((role) => role.id === roleId).map(({ id, name }) => ({ id, name })),
});

const users: Record<string, TestUser> = {
  [STAFF_USER_ID]: user(STAFF_USER_ID, 'practitioner-staff', 'role-staff'),
  [PROVIDER_USER_ID]: user(PROVIDER_USER_ID, PROVIDER_PRACTITIONER_ID, 'role-provider'),
  [OTHER_PROVIDER_USER_ID]: user(OTHER_PROVIDER_USER_ID, OTHER_PROVIDER_PRACTITIONER_ID, 'role-provider'),
  [RESTRICTED_PROVIDER_USER_ID]: user(RESTRICTED_PROVIDER_USER_ID, PROVIDER_PRACTITIONER_ID, 'role-provider', {
    rule: [{ resource: 'Telemed:*', action: 'Telemed:CreateRoom', effect: 'Deny' }],
  }),
};

const tokenUserId: Record<string, string> = {
  [STAFF_TOKEN]: STAFF_USER_ID,
  [PROVIDER_TOKEN]: PROVIDER_USER_ID,
  [RESTRICTED_PROVIDER_TOKEN]: RESTRICTED_PROVIDER_USER_ID,
};

const practitioner = (id: string, states: string[]): Practitioner => ({
  resourceType: 'Practitioner',
  id,
  qualification: states.map((state) => ({
    code: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0360|2.7', code: 'MD' }] },
    extension: [
      {
        url: 'http://hl7.org/fhir/us/davinci-pdex-plan-net/StructureDefinition/practitioner-qualification',
        extension: [
          { url: 'status', valueCode: 'active' },
          { url: 'whereValid', valueCodeableConcept: { coding: [{ code: state }] } },
        ],
      },
    ],
  })),
});

const practitioners: Record<string, Practitioner> = {
  'practitioner-staff': practitioner('practitioner-staff', []),
  [PROVIDER_PRACTITIONER_ID]: practitioner(PROVIDER_PRACTITIONER_ID, ['NY']),
  [OTHER_PROVIDER_PRACTITIONER_ID]: practitioner(OTHER_PROVIDER_PRACTITIONER_ID, ['NY', 'CA']),
};

const locations: Record<string, Location> = {
  'location-ny': { resourceType: 'Location', id: 'location-ny', address: { state: 'NY' } },
  'location-ca': { resourceType: 'Location', id: 'location-ca', address: { state: 'CA' } },
};

const appointment = (id: string, locationId?: string): Appointment => ({
  resourceType: 'Appointment',
  id,
  status: 'booked',
  participant: [
    { actor: { reference: `Patient/patient-${id}` }, status: 'accepted' },
    ...(locationId ? [{ actor: { reference: `Location/${locationId}` }, status: 'accepted' as const }] : []),
  ],
});

const videoEncounter = (appointmentId: string): Encounter => ({
  resourceType: 'Encounter',
  id: appointmentId.replace('appointment', 'encounter'),
  status: 'arrived',
  class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'VR' },
  statusHistory: [{ status: 'arrived', period: { start: '2024-01-01T00:00:00.000Z' } }],
  appointment: [{ reference: `Appointment/${appointmentId}` }],
  extension: [
    {
      url: VIDEO_EXTENSION_URL,
      extension: [{ url: 'channelType', valueCoding: { code: 'twilio-video-group-rooms' } }],
    },
  ],
});

const appointments: Record<string, Appointment> = {
  [NY_APPOINTMENT_ID]: appointment(NY_APPOINTMENT_ID, 'location-ny'),
  [CA_APPOINTMENT_ID]: appointment(CA_APPOINTMENT_ID, 'location-ca'),
  [NO_LOCATION_APPOINTMENT_ID]: appointment(NO_LOCATION_APPOINTMENT_ID),
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const readBody = async (req: http.IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
};

/**
 * In-process stand-in for the auth, project and FHIR APIs. `laterReads` makes every read after the first
 * of an appointment or of `/user/me` return a different record.
 */
const startFakeProjectApi = async (
  laterReads: { appointmentId?: string; userId?: string } = {},
): Promise<FakeProjectApi> => {
  const writes: WriteCall[] = [];
  const createdEncounters = new Map<string, Encounter>();
  const readCounts = new Map<string, number>();
  const countRead = (key: string): number => {
    const count = (readCounts.get(key) ?? 0) + 1;
    readCounts.set(key, count);
    return count;
  };

  const server = http.createServer(async (req, res) => {
    const send = (statusCode: number, body: unknown): void => {
      res.writeHead(statusCode, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = req.method ?? 'GET';
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const [, first, second] = url.pathname.split('/');

    if (method === 'POST' && url.pathname === '/oauth/token') {
      return send(200, { access_token: M2M_TOKEN });
    }
    if (method === 'GET' && url.pathname === '/user/me') {
      const userId = tokenUserId[token];
      if (!userId) return send(401, { message: 'not a user session' });
      const served = laterReads.userId && countRead('me') > 1 ? laterReads.userId : userId;
      return send(200, clone(users[served]));
    }
    if (method === 'GET' && url.pathname === '/iam/role' && token === M2M_TOKEN) {
      return send(200, roles);
    }
    if (method === 'GET' && url.pathname === '/r4/Appointment') {
      const requestedId = url.searchParams.get('_id') ?? '';
      const servedId = laterReads.appointmentId && countRead(requestedId) > 1 ? laterReads.appointmentId : requestedId;
      const served = appointments[servedId];
      return send(200, {
        resourceType: 'Bundle',
        type: 'searchset',
        entry: served ? [{ resource: clone(served) }, { resource: videoEncounter(servedId) }] : [],
      });
    }
    if (method === 'GET' && url.pathname === '/r4/RelatedPerson') {
      return send(200, { resourceType: 'Bundle', type: 'searchset', entry: [] });
    }
    if (method === 'GET' && first === 'r4' && second === 'Practitioner') {
      const resource = practitioners[url.pathname.split('/')[3]];
      return resource ? send(200, resource) : send(404, { message: 'not found' });
    }
    if (method === 'GET' && first === 'r4' && second === 'Location') {
      const resource = locations[url.pathname.split('/')[3]];
      return resource ? send(200, resource) : send(404, { message: 'not found' });
    }
    if (method !== 'GET') {
      const raw = await readBody(req);
      const body = raw ? JSON.parse(raw) : undefined;
      writes.push({ method, path: url.pathname, body });
      if (method === 'POST' && url.pathname === '/telemed/room') {
        const encounter: Encounter = clone(body.encounter);
        encounter.extension = [
          ...(encounter.extension ?? []),
          {
            url: VIDEO_EXTENSION_URL,
            extension: [
              { url: 'channelType', valueCoding: { code: 'twilio-video-group-rooms' } },
              { url: 'addressString', valueString: `room-${encounter.id}` },
            ],
          },
        ];
        createdEncounters.set(encounter.id!, encounter);
        return send(200, { encounter });
      }
      return send(200, {});
    }
    if (method === 'GET' && url.pathname === '/telemed/token') {
      const caller = users[tokenUserId[token] ?? ''];
      const encounter = createdEncounters.get(url.searchParams.get('encounterId') ?? '');
      const isParticipant = encounter?.participant?.some((item) => item.individual?.reference === caller?.profile);
      return isParticipant ? send(200, { token: 'placeholder-video-token' }) : send(403, { message: 'denied' });
    }
    return send(404, { message: `no route for ${method} ${url.pathname}` });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    writes,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
};

const initSession = async (
  api: FakeProjectApi,
  callerToken: string,
  body: { appointmentId: string; userId?: string },
): Promise<{ statusCode: number; body: Record<string, unknown> }> => {
  const response = await index({
    headers: { Authorization: `Bearer ${callerToken}` },
    body: JSON.stringify(body),
    secrets: {
      AUTH0_ENDPOINT: `${api.baseUrl}/oauth/token`,
      URGENT_CARE_AUTH0_CLIENT: 'placeholder-client',
      URGENT_CARE_AUTH0_SECRET: 'placeholder-secret',
      AUTH0_AUDIENCE: 'placeholder-audience',
      FHIR_API: api.baseUrl,
      PROJECT_API: api.baseUrl,
    },
  });
  return { statusCode: response.statusCode, body: JSON.parse(response.body) };
};

const practitionerRefs = (encounter: Encounter | undefined): string[] =>
  (encounter?.participant ?? [])
    .map((item) => item.individual?.reference ?? '')
    .filter((reference) => reference.startsWith('Practitioner/'));

let api: FakeProjectApi | undefined;

afterEach(async () => {
  await api?.close();
  api = undefined;
});

describe('init-telemed-session', () => {
  it('only lets the provider role create video rooms', () => {
    expect(accessPolicyAllows(STAFF_RULES, 'Telemed:CreateRoom', 'Telemed:Room')).toBe(false);
    expect(accessPolicyAllows(PROVIDER_RULES, 'Telemed:CreateRoom', 'Telemed:Room')).toBe(true);
  });

  it('opens a video room for the signed-in provider on an appointment in a licensed state', async () => {
    api = await startFakeProjectApi();
    const result = await initSession(api, PROVIDER_TOKEN, {
      appointmentId: NY_APPOINTMENT_ID,
      userId: PROVIDER_USER_ID,
    });

    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({ encounterId: NY_ENCOUNTER_ID, videoRoomId: `room-${NY_ENCOUNTER_ID}` });
    expect(api.writes).toHaveLength(1);
    const encounter = api.writes[0].body?.encounter;
    expect(encounter?.status).toBe('in-progress');
    expect(practitionerRefs(encounter)).toEqual([`Practitioner/${PROVIDER_PRACTITIONER_ID}`]);
  });

  it('does not require a userId in the request body', async () => {
    api = await startFakeProjectApi();
    const result = await initSession(api, PROVIDER_TOKEN, { appointmentId: NY_APPOINTMENT_ID });

    expect(result.statusCode).toBe(200);
    expect(practitionerRefs(api.writes[0].body?.encounter)).toEqual([`Practitioner/${PROVIDER_PRACTITIONER_ID}`]);
  });

  it('records the signed-in provider rather than the userId in the request body', async () => {
    api = await startFakeProjectApi();
    const result = await initSession(api, PROVIDER_TOKEN, {
      appointmentId: NY_APPOINTMENT_ID,
      userId: OTHER_PROVIDER_USER_ID,
    });

    expect(result.statusCode).toBe(200);
    expect(api.writes).toHaveLength(1);
    expect(practitionerRefs(api.writes[0].body?.encounter)).toEqual([`Practitioner/${PROVIDER_PRACTITIONER_ID}`]);
  });

  it.each([OTHER_PROVIDER_USER_ID, STAFF_USER_ID])(
    'rejects staff users without creating a room (body userId %s)',
    async (userId) => {
      api = await startFakeProjectApi();
      const result = await initSession(api, STAFF_TOKEN, { appointmentId: CA_APPOINTMENT_ID, userId });

      expect(result.statusCode).toBe(403);
      expect(api.writes).toEqual([]);
    },
  );

  it('rejects a provider whose access policy denies creating video rooms', async () => {
    api = await startFakeProjectApi();
    const result = await initSession(api, RESTRICTED_PROVIDER_TOKEN, { appointmentId: NY_APPOINTMENT_ID });

    expect(result.statusCode).toBe(403);
    expect(api.writes).toEqual([]);
  });

  it('rejects a token that does not belong to a signed-in user', async () => {
    api = await startFakeProjectApi();
    const result = await initSession(api, M2M_TOKEN, { appointmentId: NY_APPOINTMENT_ID, userId: PROVIDER_USER_ID });

    expect(result.statusCode).not.toBe(200);
    expect(api.writes).toEqual([]);
  });

  it.each([CA_APPOINTMENT_ID, NO_LOCATION_APPOINTMENT_ID])(
    'rejects appointment %s outside the provider license states',
    async (appointmentId) => {
      api = await startFakeProjectApi();
      const result = await initSession(api, PROVIDER_TOKEN, { appointmentId, userId: PROVIDER_USER_ID });

      expect(result.statusCode).toBe(403);
      expect(api.writes).toEqual([]);
    },
  );

  it('acts on the appointment and provider it authorized even if later reads differ', async () => {
    api = await startFakeProjectApi({ appointmentId: CA_APPOINTMENT_ID, userId: OTHER_PROVIDER_USER_ID });
    const result = await initSession(api, PROVIDER_TOKEN, { appointmentId: NY_APPOINTMENT_ID });

    expect(result.statusCode).toBe(200);
    expect(api.writes).toHaveLength(1);
    const encounter = api.writes[0].body?.encounter;
    expect(encounter?.id).toBe(NY_ENCOUNTER_ID);
    expect(encounter?.appointment?.[0].reference).toBe(`Appointment/${NY_APPOINTMENT_ID}`);
    expect(practitionerRefs(encounter)).toEqual([`Practitioner/${PROVIDER_PRACTITIONER_ID}`]);
  });
});
