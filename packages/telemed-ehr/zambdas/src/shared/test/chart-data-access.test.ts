import { AppClient, BatchInput, BatchInputRequest, FhirClient } from '@zapehr/sdk';
import { Bundle, Encounter, FhirResource } from 'fhir/r4';
import { makeAllergyResource, makeConditionResource, makeMedicationResource } from 'ehr-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { index as deleteChartData } from '../../delete-chart-data';
import { index as getChartData } from '../../get-chart-data';
import { index as saveChartData } from '../../save-chart-data';
import {
  ChartAccessDeniedError,
  getAuthorizedChartEncounter,
  getEncounterChartResourceIds,
} from '../chart-data-access';

const CLIENT_CONFIG = { apiUrl: 'https://fhir.example.test', accessToken: 'service-token' };
const PROVIDER_TOKEN = 'provider-token';
const OTHER_PROVIDER_TOKEN = 'other-provider-token';

const profilesByToken: Record<string, string> = {
  [PROVIDER_TOKEN]: 'Practitioner/practitioner-1',
  [OTHER_PROVIDER_TOKEN]: 'Practitioner/practitioner-2',
};

const makeEncounter = (id: string, patientId: string, practitionerId: string): Encounter => ({
  resourceType: 'Encounter',
  id,
  status: 'in-progress',
  class: { code: 'VR' },
  subject: { reference: `Patient/${patientId}` },
  participant: [{ individual: { reference: `Practitioner/${practitionerId}` } }],
});

// ehr-utils builds resources against its own copy of the FHIR types.
const chartResource = (resource: object): FhirResource => resource as FhirResource;

let resources: FhirResource[] = [];
let transactions: BatchInputRequest[][] = [];
let fhirClient: FhirClient;

const createAppClientFor = (token: string): AppClient => {
  const appClient = new AppClient({ ...CLIENT_CONFIG, accessToken: token });
  appClient.getMe = vi.fn(async () => ({
    id: token,
    name: token,
    email: `${token}@example.test`,
    profile: profilesByToken[token] ?? '',
    accessPolicy: '',
  }));
  return appClient;
};

const search = (url: string): FhirResource[] => {
  const [path, query] = url.split('?');
  const resourceType = path.replace(/^\//, '');
  const params = new URLSearchParams(query);
  return resources.filter((resource) => {
    if (resource.resourceType !== resourceType) return false;
    const id = params.get('_id');
    if (id && resource.id !== id) return false;
    const patient = params.get('patient') ?? params.get('subject');
    const patientRef = resource.resourceType === 'AllergyIntolerance' ? resource.patient : (resource as any).subject;
    if (patient && patientRef?.reference !== patient) return false;
    return true;
  });
};

vi.mock('../getAuth0Token', () => ({ getAuth0Token: async () => 'service-token' }));
vi.mock('../helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../helpers')>()),
  createFhirClient: () => fhirClient,
  createAppClient: (token: string) => createAppClientFor(token),
}));

const request = (token: string, body: Record<string, unknown>): any => ({
  headers: { Authorization: `Bearer ${token}` },
  body: JSON.stringify(body),
  secrets: {},
});

const transactionRequests = (): BatchInputRequest[] => transactions.flat();

describe('chart data access', () => {
  beforeEach(() => {
    resources = [
      { resourceType: 'Patient', id: 'patient-1' },
      { resourceType: 'Patient', id: 'patient-2' },
      makeEncounter('encounter-1', 'patient-1', 'practitioner-1'),
      makeEncounter('encounter-2', 'patient-2', 'practitioner-2'),
      chartResource(
        makeConditionResource(
          'encounter-1',
          'patient-1',
          { resourceId: 'condition-1', description: 'asthma' },
          'medical-condition',
        ),
      ),
      chartResource(
        makeAllergyResource(
          'encounter-2',
          'patient-2',
          { resourceId: 'allergy-2', type: 'food', agentOrSubstance: 'peanuts' },
          'known-allergy',
        ),
      ),
      chartResource(
        makeMedicationResource(
          'encounter-2',
          'patient-2',
          { resourceId: 'medication-2', name: 'ibuprofen' },
          'current-medication',
        ),
      ),
    ];
    transactions = [];

    fhirClient = new FhirClient(CLIENT_CONFIG);
    fhirClient.searchResources = vi.fn(async ({ searchParams }: any) => {
      const id = searchParams.find((param: any) => param.name === '_id')?.value;
      const encounter = resources.find((resource) => resource.resourceType === 'Encounter' && resource.id === id);
      const patient = resources.find(
        (resource) => `Patient/${resource.id}` === (encounter as Encounter | undefined)?.subject?.reference,
      );
      return [encounter, patient].filter(Boolean);
    }) as any;
    fhirClient.batchRequest = vi.fn(
      async ({ requests }: BatchInput): Promise<Bundle> => ({
        resourceType: 'Bundle',
        type: 'batch-response',
        entry: requests.map(({ url }) => ({
          response: { status: '200', outcome: { resourceType: 'OperationOutcome', id: 'ok', issue: [] } },
          resource: {
            resourceType: 'Bundle',
            type: 'searchset',
            entry: search(url).map((resource) => ({ resource })),
          },
        })),
      }),
    );
    fhirClient.transactionRequest = vi.fn(async ({ requests }: BatchInput): Promise<Bundle> => {
      transactions.push(requests);
      return {
        resourceType: 'Bundle',
        type: 'transaction-response',
        entry: requests.map((item) => ({ resource: 'resource' in item ? (item.resource as FhirResource) : undefined })),
      };
    });
  });

  describe('getAuthorizedChartEncounter', () => {
    it('returns the encounter and patient for a participating practitioner', async () => {
      const authorized = await getAuthorizedChartEncounter(
        'encounter-1',
        fhirClient,
        createAppClientFor(PROVIDER_TOKEN),
      );
      expect(authorized.encounterId).toBe('encounter-1');
      expect(authorized.patientId).toBe('patient-1');
    });

    it('rejects a practitioner who does not participate in the encounter', async () => {
      await expect(
        getAuthorizedChartEncounter('encounter-2', fhirClient, createAppClientFor(PROVIDER_TOKEN)),
      ).rejects.toBeInstanceOf(ChartAccessDeniedError);
    });

    it('rejects a user without a practitioner profile', async () => {
      await expect(
        getAuthorizedChartEncounter('encounter-1', fhirClient, createAppClientFor('unknown-token')),
      ).rejects.toBeInstanceOf(ChartAccessDeniedError);
    });
  });

  describe('getEncounterChartResourceIds', () => {
    it('only verifies ids of the expected type that belong to the encounter and patient', async () => {
      const ids = await getEncounterChartResourceIds(
        [
          { resourceType: 'Condition', resourceId: 'condition-1' },
          { resourceType: 'AllergyIntolerance', resourceId: 'allergy-2' },
          { resourceType: 'AllergyIntolerance', resourceId: 'condition-1' },
        ],
        {
          encounter: makeEncounter('encounter-1', 'patient-1', 'practitioner-1'),
          patient: { resourceType: 'Patient', id: 'patient-1' },
          encounterId: 'encounter-1',
          patientId: 'patient-1',
        },
        fhirClient,
      );
      expect(ids.has('Condition', 'condition-1')).toBe(true);
      expect(ids.has('AllergyIntolerance', 'allergy-2')).toBe(false);
      expect(ids.has('AllergyIntolerance', 'condition-1')).toBe(false);
    });
  });

  describe('get-chart-data', () => {
    it('returns chart data to a participating practitioner', async () => {
      const response = await getChartData(request(PROVIDER_TOKEN, { encounterId: 'encounter-1' }));
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body).conditions).toEqual([{ resourceId: 'condition-1', description: 'asthma' }]);
    });

    it('does not return chart data for an encounter the caller does not participate in', async () => {
      const response = await getChartData(request(PROVIDER_TOKEN, { encounterId: 'encounter-2' }));
      expect(response.statusCode).toBe(403);
      expect(response.body).not.toContain('peanuts');
      expect(fhirClient.batchRequest).not.toHaveBeenCalled();
    });
  });

  describe('save-chart-data', () => {
    it('updates a resource already linked to the encounter', async () => {
      const response = await saveChartData(
        request(PROVIDER_TOKEN, {
          encounterId: 'encounter-1',
          conditions: [{ resourceId: 'condition-1', description: 'mild asthma' }],
        }),
      );
      expect(response.statusCode).toBe(200);
      expect(transactionRequests()).toEqual([
        expect.objectContaining({ method: 'PUT', url: '/Condition/condition-1' }),
      ]);
    });

    it('creates a new resource instead of overwriting one from another encounter', async () => {
      const response = await saveChartData(
        request(PROVIDER_TOKEN, {
          encounterId: 'encounter-1',
          allergies: [{ resourceId: 'allergy-2', type: 'food', agentOrSubstance: 'shellfish' }],
          medications: [{ resourceId: 'medication-2', name: 'aspirin' }],
          conditions: [{ resourceId: 'allergy-2', description: 'type confusion' }],
        }),
      );
      expect(response.statusCode).toBe(200);
      const requests = transactionRequests();
      expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
        'POST /Condition',
        'POST /MedicationAdministration',
        'POST /AllergyIntolerance',
      ]);
      requests.forEach((item) => {
        const resource = (item as { resource: FhirResource }).resource;
        expect(resource.id).toBeUndefined();
        expect(JSON.stringify(resource)).toContain('Encounter/encounter-1');
        expect(JSON.stringify(resource)).not.toContain('patient-2');
      });
    });

    it('does not write chart data for an encounter the caller does not participate in', async () => {
      const response = await saveChartData(
        request(PROVIDER_TOKEN, {
          encounterId: 'encounter-2',
          allergies: [{ type: 'food', agentOrSubstance: 'shellfish' }],
        }),
      );
      expect(response.statusCode).toBe(403);
      expect(fhirClient.transactionRequest).not.toHaveBeenCalled();
    });
  });

  describe('delete-chart-data', () => {
    it('deletes a resource linked to the encounter', async () => {
      const response = await deleteChartData(
        request(PROVIDER_TOKEN, { encounterId: 'encounter-1', conditions: [{ resourceId: 'condition-1' }] }),
      );
      expect(response.statusCode).toBe(200);
      expect(transactionRequests()).toEqual([{ method: 'DELETE', url: '/Condition/condition-1' }]);
    });

    it('refuses to delete resources that are not linked to the encounter', async () => {
      const response = await deleteChartData(
        request(PROVIDER_TOKEN, {
          encounterId: 'encounter-1',
          conditions: [{ resourceId: 'condition-1' }],
          allergies: [{ resourceId: 'allergy-2', type: 'food' }],
        }),
      );
      expect(response.statusCode).toBe(403);
      expect(fhirClient.transactionRequest).not.toHaveBeenCalled();
    });

    it('refuses to delete for an encounter the caller does not participate in', async () => {
      const response = await deleteChartData(
        request(OTHER_PROVIDER_TOKEN, { encounterId: 'encounter-1', conditions: [{ resourceId: 'condition-1' }] }),
      );
      expect(response.statusCode).toBe(403);
      expect(fhirClient.transactionRequest).not.toHaveBeenCalled();
    });
  });
});
