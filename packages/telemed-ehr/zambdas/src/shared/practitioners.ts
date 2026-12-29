import { FhirClient, User } from '@zapehr/sdk';
import { Practitioner, Resource } from 'fhir/r4';

export async function getPractitionerResourceForUser(
  user: Pick<User, 'id' | 'profile'>,
  fhirClient: FhirClient,
): Promise<Practitioner> {
  if (!user.profile?.startsWith('Practitioner/')) {
    throw new Error(`User ${user.id} profile is not a Practitioner`);
  }
  try {
    const practitionerResource: Resource = await fhirClient.readResource({
      resourceType: 'Practitioner',
      resourceId: user.profile.replace('Practitioner/', ''),
    });

    return practitionerResource as Practitioner;
  } catch (error) {
    console.log(JSON.stringify(error));
    throw new Error(`Error occured while trying to get Practitioner resource for user ${user.id}`);
  }
}

export function getPractitionerLicenseStates(practitioner: Practitioner): string[] {
  const states: string[] = [];
  practitioner.qualification?.forEach((qualification) => {
    qualification.extension?.forEach((extension) => {
      const status = extension.extension?.find((ext) => ext.url === 'status')?.valueCode;
      if (status && status !== 'active') {
        return;
      }
      extension.extension
        ?.find((ext) => ext.url === 'whereValid')
        ?.valueCodeableConcept?.coding?.forEach((coding) => {
          if (coding.code) {
            states.push(coding.code);
          }
        });
    });
  });
  return states;
}
