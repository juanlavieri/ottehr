import { BatchInputDeleteRequest } from '@zapehr/sdk';
import { APIGatewayProxyResult } from 'aws-lambda';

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
import { deleteResourceRequest } from './helpers';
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

    // 0. get encounter and patient the caller is authorized to chart
    console.log(`Authorizing access to encounter ${encounterId}`);
    const userAppClient = createAppClient(getUserToken(input), secrets);
    const authorized = await getAuthorizedChartEncounter(encounterId, fhirClient, userAppClient);
    const patient = authorized.patient;
    console.log(`Got encounter with id ${authorized.encounterId} for patient ${patient.id}`);

    const resourcesToDelete: { resourceType: ChartResourceType; resourceId: string | undefined }[] = [];

    // 1. delete Medical Condition associated with chief complaint
    if (chiefComplaint) {
      resourcesToDelete.push({ resourceType: 'Condition', resourceId: chiefComplaint.resourceId });
    }
    if (ros) {
      resourcesToDelete.push({ resourceType: 'Condition', resourceId: ros.resourceId });
    }

    // 2. delete Medical Conditions
    conditions?.forEach((element) => {
      resourcesToDelete.push({ resourceType: 'Condition', resourceId: element.resourceId });
    });

    // 3. delete Current Medications
    medications?.forEach((element) => {
      resourcesToDelete.push({ resourceType: 'MedicationAdministration', resourceId: element.resourceId });
    });

    // 4. delete Allergies
    allergies?.forEach((element) => {
      resourcesToDelete.push({ resourceType: 'AllergyIntolerance', resourceId: element.resourceId });
    });

    if (proceduresNote) {
      resourcesToDelete.push({ resourceType: 'Procedure', resourceId: proceduresNote.resourceId });
    }

    // 5. delete Procedures
    procedures?.forEach((element) => {
      resourcesToDelete.push({ resourceType: 'Procedure', resourceId: element.resourceId });
    });

    // 6. delete Observations
    if (observations) {
      resourcesToDelete.push({ resourceType: 'Observation', resourceId: observations.resourceId });
    }

    const encounterResourceIds = await getEncounterChartResourceIds(resourcesToDelete, authorized, fhirClient);
    const deleteRequests: BatchInputDeleteRequest[] = resourcesToDelete.map(({ resourceType, resourceId }) =>
      deleteResourceRequest(resourceType, resourceId, encounterResourceIds),
    );

    console.log('Starting a transaction update of chart data...');
    await fhirClient.transactionRequest({
      requests: deleteRequests,
    });
    console.log('Updated chart data as a transaction');

    return {
      body: JSON.stringify({
        patientId: patient.id,
      }),
      statusCode: 200,
    };
  } catch (error) {
    console.log(error);
    if (error instanceof ChartAccessDeniedError) {
      return { body: JSON.stringify({ message: error.message }), statusCode: 403 };
    }
    return {
      body: JSON.stringify({ message: 'Error deleting encounter data' }),
      statusCode: 500,
    };
  }
};
