import { FhirClient, User } from '@zapehr/sdk';
import { PatientInfo } from 'ottehr-utils';
import { createAppointment } from '../src/appointment/create-appointment';
import { getPhoneNumberForNewPatient } from '../src/appointment/create-appointment/logic/conversation';

const newPatient: PatientInfo = {
  firstName: 'Jane',
  lastName: 'Doe',
  sex: 'female',
  dateOfBirth: '2015-06-15',
  reasonForVisit: ['Cough'],
  email: 'jane@example.com',
  emailUser: 'Patient',
  phoneNumber: '5550001111',
} as PatientInfo;

const makeUser = (name: string, roleNames: string[] = []): User =>
  ({
    id: 'user-1',
    name,
    email: '',
    profile: 'Patient/patient-1',
    accessPolicy: {},
    roles: roleNames.map((roleName) => ({ id: `role-${roleName}`, name: roleName })),
  }) as User;

describe('getPhoneNumberForNewPatient', () => {
  test('uses the signed-in phone number for patient users and ignores the requested phone number', () => {
    expect(getPhoneNumberForNewPatient(newPatient, makeUser('+15552223333'))).toBe('+15552223333');
  });

  test.each(['Administrator', 'Manager', 'Staff', 'Provider'])(
    'uses the requested phone number for %s users',
    (role) => {
      expect(getPhoneNumberForNewPatient(newPatient, makeUser('staff@example.com', [role]))).toBe('+15550001111');
    },
  );

  test.each([
    ['an email user', makeUser('jane@example.com')],
    ['an email user with the Patient role', makeUser('jane@example.com', ['Patient'])],
    ['an email user whose address starts with a phone number', makeUser('+15550001111@example.com')],
  ])('rejects %s', (_, user) => {
    expect(() => getPhoneNumberForNewPatient(newPatient, user)).toThrow();
  });
});

describe('createAppointment', () => {
  test('rejects a new patient for an email user before writing anything to FHIR', async () => {
    const fhirClient = {
      createResource: jest.fn(),
      patchResource: jest.fn(),
      searchResources: jest.fn(),
      transactionRequest: jest.fn(),
    };

    await expect(
      createAppointment('CA', newPatient, fhirClient as unknown as FhirClient, makeUser('jane@example.com'), {
        ENVIRONMENT: 'local',
      }),
    ).rejects.toThrow('User must sign in with a phone number to add a new patient');

    expect(fhirClient.transactionRequest).not.toHaveBeenCalled();
    expect(fhirClient.createResource).not.toHaveBeenCalled();
    expect(fhirClient.patchResource).not.toHaveBeenCalled();
  });
});
