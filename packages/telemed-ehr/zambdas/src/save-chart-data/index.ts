import { BatchInputPostRequest, BatchInputPutRequest } from '@zapehr/sdk';
import { APIGatewayProxyResult } from 'aws-lambda';
import {
  ExamCardsNames,
  ExamFieldsNames,
  SNOMEDCodeConceptInterface,
  makeAllergyResource,
  makeConditionResource,
  makeExamObservationResource,
  makeMedicationResource,
  makeObservationResource,
  makeProcedureResource,
} from 'ehr-utils';
import { examCardsMap, examFieldsMap } from 'ehr-utils/lib/types/api/chart-data/exam-fields-map';
import { FhirResource } from 'fhir/r4';
import { getAuth0Token as getM2MClientToken } from '../shared';
import {
  ChartAccessDeniedError,
  ChartResourceType,
  getAuthorizedChartEncounter,
  getEncounterChartResourceIds,
  getUserToken,
} from '../shared/chart-data-access';
import { createAppClient, createFhirClient } from '../shared/helpers';
import { ZambdaInput } from '../types';
import { saveOrUpdateResourceRequest, validateBundleAndExtractSavedChartData } from './helpers';
import { validateRequestParameters } from './validateRequestParameters';

// Lifting up value to outside of the handler allows it to stay in memory across warm lambda invocations
let m2mtoken: string;

export const index = async (input: ZambdaInput): Promise<APIGatewayProxyResult> => {
  try {
    console.log(`Input: ${JSON.stringify(input)}`);
    console.log('Validating input');
    const {
      encounterId,
      chiefComplaint,
      ros,
      conditions,
      medications,
      allergies,
      proceduresNote,
      procedures,
      observations,
      secrets,
      examObservations,
    } = validateRequestParameters(input);

    console.log('Getting token');
    if (!m2mtoken) {
      console.log('getting m2m token for service calls...');
      m2mtoken = await getM2MClientToken(secrets); // keeping token externally for reuse
    } else {
      console.log('already have a token, no need to update');
    }
    console.debug('token (sans signature)', m2mtoken.substring(0, m2mtoken.lastIndexOf('.')));

    const fhirClient = createFhirClient(m2mtoken, secrets);

    console.log(`Authorizing access to encounter ${encounterId}`);
    const userAppClient = createAppClient(getUserToken(input), secrets);
    const authorized = await getAuthorizedChartEncounter(encounterId, fhirClient, userAppClient);
    const patientId = authorized.patientId;
    console.log(`Got encounter with id ${authorized.encounterId} for patient ${patientId}`);

    const chartResources: FhirResource[] = [];

    if (chiefComplaint) {
      // convert cheif complaint Medical Conditions to Conditions preserve FHIR resource ID, add to encounter
      chartResources.push(makeConditionResource(authorized.encounterId, patientId, chiefComplaint, 'chief-complaint'));
    }

    if (ros) {
      // convert ROS to Conditions preserve FHIR resource ID, add to encounter
      chartResources.push(makeConditionResource(authorized.encounterId, patientId, ros, 'ros'));
    }

    // convert Medical Conditions [] to Conditions [] and preserve FHIR resource IDs
    conditions?.forEach((condition) => {
      chartResources.push(makeConditionResource(authorized.encounterId, patientId, condition, 'medical-condition'));
    });

    // convert Medications [] to MeicationStatement+Medication [] and preserve FHIR resource IDs
    medications?.forEach((medication) => {
      chartResources.push(makeMedicationResource(authorized.encounterId, patientId, medication, 'current-medication'));
    });

    // convert Allergy [] to AllergyIntolerance [] and preserve FHIR resource IDs
    allergies?.forEach((allergy) => {
      chartResources.push(makeAllergyResource(authorized.encounterId, patientId, allergy, 'known-allergy'));
    });

    procedures?.forEach((procedure) => {
      chartResources.push(makeProcedureResource(authorized.encounterId, patientId, procedure, 'surgical-history'));
    });

    if (proceduresNote) {
      // convert Procedure to Procedure (FHIR) and preserve FHIR resource IDs
      chartResources.push(
        makeProcedureResource(authorized.encounterId, patientId, proceduresNote, 'surgical-history-note'),
      );
    }

    if (observations) {
      // convert Ovservation to Observation (FHIR) [] and preserve FHIR resource IDs

      chartResources.push(
        makeObservationResource(authorized.encounterId, patientId, observations, 'additional-question'),
      );
    }

    // convert ExamObservation[] to Observation(FHIR)[] and preserve FHIR resource IDs
    examObservations?.forEach((element) => {
      const mappedSnomedField = examFieldsMap[element.field as ExamFieldsNames];
      const mappedSnomedCard = examCardsMap[element.field as ExamCardsNames];
      let snomedCode: SNOMEDCodeConceptInterface;

      if (!mappedSnomedField && !mappedSnomedCard)
        throw new Error('Provided "element.field" property is not recognized.');
      if (mappedSnomedField && typeof element.value === 'boolean') {
        element.note = undefined;
        snomedCode = mappedSnomedField;
      } else if (mappedSnomedCard && element.note) {
        element.value = undefined;
        snomedCode = mappedSnomedCard;
      } else {
        throw new Error(
          `Exam observation resource must contain string field: 'note', or boolean: 'value', depends on this resource type is exam-field or exam-card. Resource type determines by 'field' prop.`,
        );
      }

      chartResources.push(makeExamObservationResource(authorized.encounterId, patientId, element, snomedCode));
    });

    const encounterResourceIds = await getEncounterChartResourceIds(
      chartResources.map((resource) => ({
        resourceType: resource.resourceType as ChartResourceType,
        resourceId: resource.id,
      })),
      authorized,
      fhirClient,
    );
    const saveOrUpdateRequests: (BatchInputPostRequest | BatchInputPutRequest)[] = chartResources.map((resource) =>
      saveOrUpdateResourceRequest(resource, encounterResourceIds),
    );

    console.log('Starting a transaction update of chart data...');
    const transactionBundle = await fhirClient.transactionRequest({
      requests: saveOrUpdateRequests,
    });
    console.log('Updated chart data as a transaction');

    const output = validateBundleAndExtractSavedChartData(transactionBundle, patientId);

    return {
      body: JSON.stringify(output),
      statusCode: 200,
    };
  } catch (error) {
    console.log(error);
    if (error instanceof ChartAccessDeniedError) {
      return { body: JSON.stringify({ message: error.message }), statusCode: 403 };
    }
    return {
      body: JSON.stringify({ message: 'Error saving encounter data...' }),
      statusCode: 500,
    };
  }
};
