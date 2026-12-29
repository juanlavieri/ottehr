import { applyPatch, Operation } from 'fast-json-patch';
import { FhirResource, Person, RelatedPerson, Resource } from 'fhir/r4';
import { FhirClient, User } from '@zapehr/sdk';
import { Secrets, SecretsKeys, ZambdaInput } from 'ottehr-utils';
import { getPatientsForUser, userIsStaff } from '../../shared/auth';
import * as helpers from '../../shared/helpers';
import { index as createAppointment } from '../index';
import { PersonSex, VisitType } from '../../types';

jest.mock('../../shared/auth', () => ({
  ...jest.requireActual('../../shared/auth'),
  getAccessToken: jest.fn(async () => 'm2m-token'),
}));

type SearchParam = { name: string; value: string };

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

// Supports the FHIR operations create-appointment and getPatientsForUser perform:
// Person search by telecom, Encounter search by participant and class,
// and the Person:relatedperson / RelatedPerson:patient includes.
class InMemoryFhir {
  private resources: Resource[] = [];
  private nextId = 1;

  client(): FhirClient {
    return {
      createResource: async <T extends Resource>(resource: T): Promise<T> => this.create(resource),
      searchResources: async (input: { resourceType: string; searchParams?: SearchParam[] }): Promise<Resource[]> =>
        this.search(input.resourceType, input.searchParams ?? []),
      patchResource: async (input: {
        resourceType: string;
        resourceId: string;
        operations: Operation[];
      }): Promise<Resource> => applyPatch(this.get(input.resourceType, input.resourceId), input.operations).newDocument,
      transactionRequest: async (input: {
        requests: { method: string; url: string; resource?: Resource }[];
      }): Promise<{ resourceType: 'Bundle'; entry: { resource: Resource }[] }> => ({
        resourceType: 'Bundle',
        entry: input.requests.map((request) => {
          if (request.method === 'GET') {
            const [resourceType, resourceId] = request.url.split('/').filter(Boolean);
            return { resource: clone(this.get(resourceType, resourceId)) };
          }
          if (request.method === 'POST' && request.resource) {
            return { resource: this.create(request.resource) };
          }
          throw new Error(`Unsupported transaction request ${request.method} ${request.url}`);
        }),
      }),
    } as unknown as FhirClient;
  }

  seed(resource: FhirResource): void {
    this.resources.push(clone(resource));
  }

  private create<T extends Resource>(resource: T): T {
    const stored = { ...clone(resource), id: resource.id ?? `resource-${this.nextId++}` };
    this.resources.push(stored);
    return clone(stored);
  }

  private get(resourceType: string, resourceId: string): Resource {
    const found = this.resources.find(
      (resource) => resource.resourceType === resourceType && resource.id === resourceId,
    );
    if (!found) {
      throw new Error(`${resourceType}/${resourceId} not found`);
    }
    return found;
  }

  private lookup(reference: string | undefined): Resource | undefined {
    const [resourceType, resourceId] = (reference ?? '').split('/');
    return this.resources.find((resource) => resource.resourceType === resourceType && resource.id === resourceId);
  }

  private search(resourceType: string, searchParams: SearchParam[]): Resource[] {
    let results = this.resources.filter((resource) => resource.resourceType === resourceType);
    for (const { name, value } of searchParams) {
      if (name === 'telecom') {
        results = results.filter((resource) =>
          (resource as Person).telecom?.some((telecom) => telecom.value === value),
        );
      } else if (name === 'participant') {
        const references = value.split(',');
        results = results.filter((resource) =>
          (resource as { participant?: { individual?: { reference?: string } }[] }).participant?.some(
            (participant) => participant.individual?.reference && references.includes(participant.individual.reference),
          ),
        );
      } else if (name === 'class') {
        results = results.filter((resource) => (resource as { class?: { code?: string } }).class?.code === value);
      }
    }

    const included: Resource[] = [];
    const includes = searchParams.map((param) => param.value);
    if (includes.includes('Person:relatedperson')) {
      results.forEach((person) =>
        (person as Person).link?.forEach((link) => {
          const relatedPerson = this.lookup(link.target.reference);
          relatedPerson && included.push(relatedPerson);
        }),
      );
    }
    if (includes.includes('RelatedPerson:patient')) {
      included
        .filter((resource) => resource.resourceType === 'RelatedPerson')
        .forEach((relatedPerson) => {
          const patient = this.lookup((relatedPerson as RelatedPerson).patient.reference);
          patient && included.push(patient);
        });
    }
    return clone([...results, ...included]);
  }
}

const ACCOUNT_PHONE_DIGITS = '5550100199';
const ACCOUNT_PHONE = `+1${ACCOUNT_PHONE_DIGITS}`;
const UNREGISTERED_PHONE_DIGITS = '5550100288';
const UNREGISTERED_PHONE = `+1${UNREGISTERED_PHONE_DIGITS}`;
const SMS_USER_PHONE = '+15550100300';

const secrets: Secrets = {
  [SecretsKeys.FHIR_API]: 'https://fhir.example.test/r4',
  [SecretsKeys.PROJECT_API]: 'https://project.example.test/v1',
  [SecretsKeys.ORGANIZATION_ID]: 'org-1',
  [SecretsKeys.URGENT_CARE_MESSAGING_DEVICE_ID]: 'device-1',
  [SecretsKeys.ENVIRONMENT]: 'local',
  [SecretsKeys.WEBSITE_URL]: 'https://intake.example.test',
};

function makeUser(name: string, roles: string[]): User {
  return {
    id: `user-${name}`,
    name,
    email: name.includes('@') ? name : '',
    profile: '',
    accessPolicy: {},
    roles: roles.map((role) => ({ id: `role-${role}`, name: role })),
  } as User;
}

const emailPatient = makeUser('booker@example.com', ['Patient']);
const smsPatient = makeUser(SMS_USER_PHONE, ['Patient']);
const frontDeskStaff = makeUser('frontdesk@example.com', ['FrontDesk']);

let fhir: InMemoryFhir;
let currentUser: User;

function seedPhoneAccount(phone: string, given: string): void {
  fhir.seed({ resourceType: 'Patient', id: `patient-${given}`, name: [{ given: [given], family: 'Lee' }] });
  fhir.seed({
    resourceType: 'RelatedPerson',
    id: `related-${given}`,
    patient: { reference: `Patient/patient-${given}` },
    telecom: [{ system: 'phone', value: phone }],
  });
  fhir.seed({
    resourceType: 'Person',
    id: `person-${given}`,
    telecom: [{ system: 'phone', value: phone }],
    link: [{ target: { reference: `RelatedPerson/related-${given}` } }],
  });
}

async function bookNewPatient(user: User, phoneNumber: string): Promise<number> {
  currentUser = user;
  const input: ZambdaInput = {
    headers: { Authorization: 'Bearer user-token' },
    secrets,
    requestContext: {},
    body: JSON.stringify({
      location: 'location-1',
      visitType: VisitType.WalkIn,
      patient: {
        firstName: 'Casey',
        lastName: 'Rivera',
        dateOfBirth: '2010-01-15',
        sex: PersonSex.male,
        email: 'casey@example.com',
        emailUser: 'Patient',
        reasonForVisit: ['cough'],
        phoneNumber,
      },
    }),
  };
  return (await createAppointment(input)).statusCode;
}

async function patientNamesFor(userName: string): Promise<string[]> {
  const patients = await getPatientsForUser(makeUser(userName, ['Patient']), fhir.client());
  return patients.map((patient) => patient.name?.[0]?.given?.[0] ?? '');
}

beforeEach(() => {
  fhir = new InMemoryFhir();
  fhir.seed({ resourceType: 'Location', id: 'location-1', name: 'Test Clinic' });
  jest.spyOn(helpers, 'createFhirClient').mockImplementation(() => fhir.client());
  jest
    .spyOn(helpers, 'createAppClient')
    .mockImplementation(
      () => ({ getMe: async () => currentUser }) as unknown as ReturnType<typeof helpers.createAppClient>,
    );
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('userIsStaff', () => {
  test('identifies staff by role rather than by user name', () => {
    expect(userIsStaff(frontDeskStaff)).toBe(true);
    expect(userIsStaff(makeUser('+15550100400', ['Provider']))).toBe(true);
    expect(userIsStaff(emailPatient)).toBe(false);
    expect(userIsStaff(makeUser('no-roles@example.com', []))).toBe(false);
  });
});

describe('create-appointment account linking for a new patient', () => {
  test('an email-authenticated patient cannot link the new patient to an existing phone account', async () => {
    seedPhoneAccount(ACCOUNT_PHONE, 'Alex');

    expect(await bookNewPatient(emailPatient, ACCOUNT_PHONE_DIGITS)).toBe(200);

    expect(await patientNamesFor(ACCOUNT_PHONE)).toEqual(['Alex']);
    expect(await patientNamesFor(emailPatient.name)).toEqual(['Casey']);
  });

  test('an email-authenticated patient cannot create an account for an unregistered phone number', async () => {
    expect(await bookNewPatient(emailPatient, UNREGISTERED_PHONE_DIGITS)).toBe(200);

    expect(await patientNamesFor(UNREGISTERED_PHONE)).toEqual([]);
  });

  test('an SMS-authenticated patient links the new patient to their own phone, not the one in the body', async () => {
    seedPhoneAccount(ACCOUNT_PHONE, 'Alex');

    expect(await bookNewPatient(smsPatient, ACCOUNT_PHONE_DIGITS)).toBe(200);

    expect(await patientNamesFor(ACCOUNT_PHONE)).toEqual(['Alex']);
    expect(await patientNamesFor(SMS_USER_PHONE)).toEqual(['Casey']);
  });

  test('staff link the new patient to the phone number entered for the patient', async () => {
    seedPhoneAccount(ACCOUNT_PHONE, 'Alex');

    expect(await bookNewPatient(frontDeskStaff, ACCOUNT_PHONE_DIGITS)).toBe(200);

    expect((await patientNamesFor(ACCOUNT_PHONE)).sort()).toEqual(['Alex', 'Casey']);
  });
});
