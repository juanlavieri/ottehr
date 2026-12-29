import { DateTime } from 'luxon';
import { AppClient, FhirClient, ClientConfig, MessagingClient, Z3Client } from '@zapehr/sdk';
import { Appointment } from 'fhir/r4';
import { Secrets, getSecret, SecretsKeys } from 'ottehr-utils';

export function formatDate(date: DateTime): string {
  return `${date.toISO()}`;
}

export function createFhirClient(token: string, secrets: Secrets | null): FhirClient {
  const FHIR_API = getSecret(SecretsKeys.FHIR_API, secrets).replace(/\/r4/g, '');
  const CLIENT_CONFIG: ClientConfig = {
    apiUrl: FHIR_API,
    accessToken: token,
  };
  console.log('creating fhir client');
  return new FhirClient(CLIENT_CONFIG);
}

export function createAppClient(token: string, secrets: Secrets | null): AppClient {
  const PROJECT_API = getSecret(SecretsKeys.PROJECT_API, secrets);
  const CLIENT_CONFIG: ClientConfig = {
    apiUrl: PROJECT_API,
    accessToken: token,
  };
  console.log('creating app client', JSON.stringify(CLIENT_CONFIG));
  return new AppClient(CLIENT_CONFIG);
}

export function createMessagingClient(token: string, secrets: Secrets | null): MessagingClient {
  const PROJECT_API = getSecret(SecretsKeys.PROJECT_API, secrets);
  const CLIENT_CONFIG: ClientConfig = {
    apiUrl: PROJECT_API,
    accessToken: token,
  };
  console.log('creating messaging client');
  return new MessagingClient(CLIENT_CONFIG);
}

export function createZ3Client(token: string, secrets: Secrets | null): Z3Client {
  const PROJECT_API = getSecret(SecretsKeys.PROJECT_API, secrets);
  const CLIENT_CONFIG: ClientConfig = {
    apiUrl: PROJECT_API,
    accessToken: token,
  };
  console.log('creating Z3 client');
  return new Z3Client(CLIENT_CONFIG);
}

export function getParticipantFromAppointment(appointment: Appointment, participant: string): string {
  const participantTemp = appointment.participant
    .find((currentParticipant: any) => currentParticipant.actor?.reference?.startsWith(participant))
    ?.actor?.reference?.replace(`${participant}/`, '');

  if (!participantTemp) {
    throw new Error('Participant not found in list of appointment participants');
  }

  return participantTemp;
}

export function checkValidBookingTime(slotTime: string): boolean {
  const slotDate = DateTime.fromISO(slotTime);

  const currentDate = DateTime.now().setZone('UTC');

  return slotDate > currentDate;
}

export function getBucketAndObjectFromZ3URL(z3URL: string, projectAPI: string): { bucket: string; object: string } {
  const updatedPhotoIdFrontUrl = z3URL.replace(`${projectAPI}/z3/object/`, '');
  const photoIdFrontItems = updatedPhotoIdFrontUrl.split('/');
  const bucket = photoIdFrontItems[0];
  const object = photoIdFrontItems.slice(1).join('/');
  return { bucket, object };
}

export const cardFileTypes = ['id-front', 'id-back', 'insurance-card-front', 'insurance-card-back'] as const;
export type CardFileType = (typeof cardFileTypes)[number];

export function isCardFileType(value: string): value is CardFileType {
  return (cardFileTypes as readonly string[]).includes(value);
}

export function getCardBucketName(fileType: CardFileType, secrets: Secrets | null): string {
  const suffix = fileType === 'id-front' || fileType === 'id-back' ? 'id-cards' : 'insurance-cards';
  return `${getSecret(SecretsKeys.PROJECT_ID, secrets)}-${suffix}`;
}

export interface CardZ3Object {
  bucket: string;
  object: string;
  patientID: string;
  url: string;
}

const fhirIdRegex = /^[A-Za-z0-9\-.]{1,64}$/;

// Card URLs reach the server from callers, and the server later sends its own bearer token to them,
// so only accept the exact shape minted by get-presigned-file-url on the configured PROJECT_API origin.
export function parseCardZ3URL(z3URL: string, fileType: CardFileType, secrets: Secrets | null): CardZ3Object {
  const invalid = new Error(`Invalid ${fileType} file url`);
  const projectAPI = new URL(getSecret(SecretsKeys.PROJECT_API, secrets));
  let parsed: URL;
  try {
    parsed = new URL(z3URL);
  } catch {
    throw invalid;
  }
  if (parsed.origin !== projectAPI.origin || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw invalid;
  }

  const projectAPIBase = projectAPI.href.replace(/\/+$/, '');
  const prefix = `${projectAPI.pathname.replace(/\/+$/, '')}/z3/`;
  if (!parsed.pathname.startsWith(prefix)) {
    throw invalid;
  }
  const segments = parsed.pathname.slice(prefix.length).split('/');
  if (segments.length !== 3) {
    throw invalid;
  }
  const [bucket, patientID, fileName] = segments;
  const fileNameRegex = new RegExp(`^\\d+-${fileType}\\.(png|jpg|jpeg)$`);
  if (
    bucket !== getCardBucketName(fileType, secrets) ||
    !fhirIdRegex.test(patientID) ||
    patientID === '.' ||
    patientID === '..' ||
    !fileNameRegex.test(fileName)
  ) {
    throw invalid;
  }

  const object = `${patientID}/${fileName}`;
  return { bucket, object, patientID, url: `${projectAPIBase}/z3/${bucket}/${object}` };
}

export function parseCardZ3URLForPatient(
  z3URL: string,
  fileType: CardFileType,
  patientID: string,
  secrets: Secrets | null,
): CardZ3Object {
  const card = parseCardZ3URL(z3URL, fileType, secrets);
  if (card.patientID !== patientID) {
    throw new Error(`Invalid ${fileType} file url`);
  }
  return card;
}

export function formatPhoneNumber(phoneNumber: string): string {
  const plusOneRegex = /^\+1\d{10}$/;
  const tenDigitRegex = /^\d{10}$/;
  if (plusOneRegex.test(phoneNumber)) {
    return phoneNumber;
  } else if (tenDigitRegex.test(phoneNumber)) {
    return `+1${phoneNumber}`;
  } else {
    throw new Error('Failed to format phone number');
  }
}
