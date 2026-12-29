import { FhirClient } from '@zapehr/sdk';
import { DocumentReference, Questionnaire } from 'fhir/r4';
import { Secrets, ZambdaInput } from 'ottehr-utils';
import { defaultQuestionnaire } from '../scripts/shared';
import { getPresignedURLsfromDocRefURLs } from '../src/get-paperwork';
import { parseCardZ3URL, parseCardZ3URLForPatient } from '../src/shared/helpers';
import { validateUpdatePaperworkParams } from '../src/update-paperwork/validateRequestParameters';

const PROJECT_API = 'https://project-api.example.com/v1';
const secrets: Secrets = { PROJECT_API, PROJECT_ID: 'project-1', ENVIRONMENT: 'local' };
const PATIENT_ID = 'patient-1';
const idFrontUrl = `${PROJECT_API}/z3/project-1-id-cards/${PATIENT_ID}/1700000000000-id-front.png`;
const idBackUrl = `${PROJECT_API}/z3/project-1-id-cards/${PATIENT_ID}/1700000000000-id-back.jpg`;
const insuranceFrontUrl = `${PROJECT_API}/z3/project-1-insurance-cards/${PATIENT_ID}/1700000000000-insurance-card-front.jpeg`;

const rejectedIdFrontUrls = [
  'https://files.example.net/id-front.png',
  `https://files.example.net/${PROJECT_API}/z3/project-1-id-cards/${PATIENT_ID}/1700000000000-id-front.png`,
  `https://project-api.example.com.files.example.net/v1/z3/project-1-id-cards/${PATIENT_ID}/1-id-front.png`,
  `https://user@project-api.example.com/v1/z3/project-1-id-cards/${PATIENT_ID}/1-id-front.png`,
  `http://project-api.example.com/v1/z3/project-1-id-cards/${PATIENT_ID}/1-id-front.png`,
  `https://project-api.example.com:8443/v1/z3/project-1-id-cards/${PATIENT_ID}/1-id-front.png`,
  `https://project-api.example.com/v2/z3/project-1-id-cards/${PATIENT_ID}/1-id-front.png`,
  `${PROJECT_API}/z3/project-2-id-cards/${PATIENT_ID}/1-id-front.png`,
  `${PROJECT_API}/z3/project-1-insurance-cards/${PATIENT_ID}/1-id-front.png`,
  `${PROJECT_API}/z3/project-1-id-cards/${PATIENT_ID}/1-id-back.png`,
  `${PROJECT_API}/z3/project-1-id-cards/${PATIENT_ID}/nested/1-id-front.png`,
  `${PROJECT_API}/z3/project-1-id-cards/${PATIENT_ID}%2Fnested/1-id-front.png`,
  `${PROJECT_API}/z3/project-1-id-cards/../../oauth/1-id-front.png`,
  `${PROJECT_API}/z3/project-1-id-cards/${PATIENT_ID}/1-id-front.png?next=1.png`,
  `${PROJECT_API}/z3/project-1-id-cards/${PATIENT_ID}/1-id-front.png#.png`,
  `${PROJECT_API}/z3/project-1-id-cards/${PATIENT_ID}/1-id-front.gif`,
  '/z3/project-1-id-cards/patient-1/1-id-front.png',
];

function paperworkAnswers(questionnaire: Questionnaire): Record<string, string | boolean> {
  const paperwork: Record<string, string | boolean> = {};
  questionnaire.item?.forEach((page) =>
    page.item?.forEach((item) => {
      if (item.type === 'boolean') {
        paperwork[item.linkId] = true;
      } else if (item.type === 'date') {
        paperwork[item.linkId] = '1990-01-15';
      } else if (item.type === 'choice') {
        paperwork[item.linkId] = item.answerOption?.[0]?.valueString || '';
      } else if (item.type === 'string' || item.type === 'text') {
        paperwork[item.linkId] = item.required ? 'Sample' : '';
      }
    }),
  );
  return {
    ...paperwork,
    'patient-filling-out-as': 'Patient (Self)',
    'patient-email': 'patient@example.com',
    'patient-number': '5555550100',
    'patient-zip': '02110',
    'payment-option': 'I will pay without insurance',
  };
}

function updatePaperworkInput(files: Record<string, { z3Url: string }>): ZambdaInput {
  return {
    headers: {},
    body: JSON.stringify({ appointmentID: 'appointment-1', paperwork: paperworkAnswers(defaultQuestionnaire), files }),
    secrets,
    requestContext: {},
  };
}

describe('card z3 urls', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('parseCardZ3URL', () => {
    test('accepts urls minted by get-presigned-file-url', () => {
      expect(parseCardZ3URL(idFrontUrl, 'id-front', secrets)).toEqual({
        bucket: 'project-1-id-cards',
        object: `${PATIENT_ID}/1700000000000-id-front.png`,
        patientID: PATIENT_ID,
        url: idFrontUrl,
      });
      expect(parseCardZ3URL(insuranceFrontUrl, 'insurance-card-front', secrets).bucket).toEqual(
        'project-1-insurance-cards',
      );
    });

    test.each(rejectedIdFrontUrls)('rejects %s', (url) => {
      expect(() => parseCardZ3URL(url, 'id-front', secrets)).toThrow('Invalid id-front file url');
    });

    test('rejects card urls stored under another patient', () => {
      expect(parseCardZ3URLForPatient(idFrontUrl, 'id-front', PATIENT_ID, secrets).url).toEqual(idFrontUrl);
      expect(() => parseCardZ3URLForPatient(idFrontUrl, 'id-front', 'patient-2', secrets)).toThrow(
        'Invalid id-front file url',
      );
    });
  });

  describe('update-paperwork validation', () => {
    test('accepts minted card urls', () => {
      const { files } = validateUpdatePaperworkParams(
        updatePaperworkInput({
          'id-front': { z3Url: idFrontUrl },
          'id-back': { z3Url: idBackUrl },
          'insurance-card-front': { z3Url: insuranceFrontUrl },
        }),
        defaultQuestionnaire,
      );
      expect(files['id-front'].z3Url).toEqual(idFrontUrl);
    });

    test.each(rejectedIdFrontUrls)('rejects id-front url %s', (url) => {
      expect(() =>
        validateUpdatePaperworkParams(
          updatePaperworkInput({ 'id-front': { z3Url: url }, 'id-back': { z3Url: idBackUrl } }),
          defaultQuestionnaire,
        ),
      ).toThrow(/Invalid id-front file url|Unsupported file type/);
    });
  });

  describe('get-paperwork presigned urls', () => {
    function photoIdDocumentReference(urls: Record<string, string>): DocumentReference {
      return {
        resourceType: 'DocumentReference',
        id: 'document-1',
        status: 'current',
        type: { coding: [{ system: 'http://loinc.org', code: '55188-7' }] },
        content: Object.entries(urls).map(([title, url]) => ({ attachment: { url, title } })),
      };
    }

    async function presignedURLsFor(docRef: DocumentReference): Promise<{ urls: unknown; fetched: string[] }> {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockImplementation(async () => new Response(JSON.stringify({ signedUrl: 'https://signed.example.com/file' })));
      const fhirClient = { searchResources: async () => [docRef] } as unknown as FhirClient;
      const urls = await getPresignedURLsfromDocRefURLs(
        PATIENT_ID,
        ['id-front', 'id-back'],
        ['55188-7'],
        fhirClient,
        secrets,
      );
      return { urls, fetched: fetchSpy.mock.calls.map(([url]) => String(url)) };
    }

    test('requests presigned downloads for stored card urls on the project api', async () => {
      const { urls, fetched } = await presignedURLsFor(photoIdDocumentReference({ 'id-front': idFrontUrl }));
      expect(fetched).toEqual([idFrontUrl]);
      expect(urls).toEqual({ 'id-front': { z3Url: idFrontUrl, presignedUrl: 'https://signed.example.com/file' } });
    });

    test('skips stored card urls that are not this patient’s project card objects', async () => {
      const { urls, fetched } = await presignedURLsFor(
        photoIdDocumentReference({
          'id-front': 'https://files.example.net/id-front.png',
          'id-back': `${PROJECT_API}/z3/project-1-id-cards/patient-2/1700000000000-id-back.png`,
        }),
      );
      expect(fetched).toEqual([]);
      expect(urls).toEqual({});
    });
  });
});
