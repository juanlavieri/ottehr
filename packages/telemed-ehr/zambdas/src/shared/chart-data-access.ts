import { AppClient, BatchInputGetRequest, FhirClient } from '@zapehr/sdk';
import { Bundle, Encounter, FhirResource, Patient, Reference } from 'fhir/r4';
import { ZambdaInput } from '../types';
import { getPatientEncounter } from './encounter';

export const CHART_RESOURCE_TYPES = [
  'Condition',
  'AllergyIntolerance',
  'MedicationAdministration',
  'Procedure',
  'Observation',
] as const;

export type ChartResourceType = (typeof CHART_RESOURCE_TYPES)[number];

export class ChartAccessDeniedError extends Error {
  constructor() {
    super('Not authorized to access chart data for this encounter');
  }
}

export interface AuthorizedChartEncounter {
  encounter: Encounter;
  patient: Patient;
  encounterId: string;
  patientId: string;
}

export function getUserToken(input: ZambdaInput): string {
  const header: unknown = input.headers?.Authorization ?? input.headers?.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    throw new ChartAccessDeniedError();
  }
  return header.replace('Bearer ', '');
}

/**
 * Chart data is read and written with the service credential, so the caller has to be checked here:
 * only a practitioner listed as a participant on the encounter may access its chart.
 */
export async function getAuthorizedChartEncounter(
  encounterId: string,
  fhirClient: FhirClient,
  userAppClient: AppClient,
): Promise<AuthorizedChartEncounter> {
  const { profile } = await userAppClient.getMe();
  if (!profile?.startsWith('Practitioner/')) {
    throw new ChartAccessDeniedError();
  }

  const { encounter, patient } = await getPatientEncounter(encounterId, fhirClient);
  if (encounter?.id === undefined || encounter.id !== encounterId) {
    throw new ChartAccessDeniedError();
  }
  if (patient?.id === undefined || encounter.subject?.reference !== `Patient/${patient.id}`) {
    throw new ChartAccessDeniedError();
  }

  const isParticipant = (encounter.participant ?? []).some(
    (participant) => participant.individual?.reference === profile,
  );
  if (!isParticipant) {
    throw new ChartAccessDeniedError();
  }

  return { encounter, patient, encounterId: encounter.id, patientId: patient.id };
}

const chartResourceKey = (resourceType: string, resourceId: string): string => `${resourceType}/${resourceId}`;

function getPatientReference(resource: FhirResource): Reference | undefined {
  if (resource.resourceType === 'AllergyIntolerance') return resource.patient;
  if ('subject' in resource) return resource.subject as Reference | undefined;
  return undefined;
}

function getEncounterReference(resource: FhirResource): Reference | undefined {
  if (resource.resourceType === 'MedicationAdministration') return resource.context;
  if ('encounter' in resource) return resource.encounter as Reference | undefined;
  return undefined;
}

export function isChartResourceLinkedToEncounter(
  resource: FhirResource,
  { encounterId, patientId }: Pick<AuthorizedChartEncounter, 'encounterId' | 'patientId'>,
): boolean {
  return (
    CHART_RESOURCE_TYPES.includes(resource.resourceType as ChartResourceType) &&
    getPatientReference(resource)?.reference === `Patient/${patientId}` &&
    getEncounterReference(resource)?.reference === `Encounter/${encounterId}`
  );
}

export interface ChartResourceIds {
  has(resourceType: string, resourceId: string | undefined): boolean;
}

/**
 * Looks up the chart resources the client referenced by id and keeps only those that already belong to the
 * authorized encounter and its patient. Ids that are not returned here must not be updated or deleted.
 */
export async function getEncounterChartResourceIds(
  references: { resourceType: ChartResourceType; resourceId: string | undefined }[],
  authorized: AuthorizedChartEncounter,
  fhirClient: FhirClient,
): Promise<ChartResourceIds> {
  const verified = new Set<string>();
  const requested = new Map<string, BatchInputGetRequest>();
  references.forEach(({ resourceType, resourceId }) => {
    if (resourceId) {
      requested.set(chartResourceKey(resourceType, resourceId), {
        method: 'GET',
        url: `/${resourceType}?_id=${encodeURIComponent(resourceId)}`,
      });
    }
  });

  if (requested.size > 0) {
    const result: Bundle = await fhirClient.batchRequest({ requests: Array.from(requested.values()) });
    (result.entry ?? []).forEach((entry) => {
      const searchset = entry.resource;
      if (searchset?.resourceType !== 'Bundle') return;
      (searchset.entry ?? []).forEach(({ resource }) => {
        if (!resource?.id) return;
        const key = chartResourceKey(resource.resourceType, resource.id);
        if (requested.has(key) && isChartResourceLinkedToEncounter(resource, authorized)) {
          verified.add(key);
        }
      });
    });
  }

  return {
    has: (resourceType, resourceId) =>
      resourceId !== undefined && verified.has(chartResourceKey(resourceType, resourceId)),
  };
}
