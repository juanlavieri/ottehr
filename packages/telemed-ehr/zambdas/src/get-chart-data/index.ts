import { BatchInputGetRequest } from '@zapehr/sdk';
import { APIGatewayProxyResult } from 'aws-lambda';
import { Bundle, FhirResource } from 'fhir/r4';
import { getAuth0Token as getM2MClientToken } from '../shared';
import { ChartAccessDeniedError, getAuthorizedChartEncounter, getUserToken } from '../shared/chart-data-access';
import { createAppClient, createFhirClient } from '../shared/helpers';
import { ZambdaInput } from '../types';
import { convertSearchResultsToResponse, createFindResourceRequest } from './helpers';
import { validateRequestParameters } from './validateRequestParameters';

// Lifting up value to outside of the handler allows it to stay in memory across warm lambda invocations
let m2mtoken: string;

export const index = async (input: ZambdaInput): Promise<APIGatewayProxyResult> => {
  try {
    console.log(`Input: ${JSON.stringify(input)}`);
    console.log('Validating input');
    const { encounterId, secrets } = validateRequestParameters(input);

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
    const { encounter, patient } = await getAuthorizedChartEncounter(encounterId, fhirClient, userAppClient);
    console.log(`Got encounter with id ${encounter.id} for patient ${patient.id}`);

    const chartDataRequests: BatchInputGetRequest[] = [];
    chartDataRequests.push(createFindResourceRequest(patient.id!, 'AllergyIntolerance', 'patient'));
    chartDataRequests.push(createFindResourceRequest(patient.id!, 'Condition', 'subject'));
    chartDataRequests.push(createFindResourceRequest(patient.id!, 'MedicationAdministration', 'subject'));
    chartDataRequests.push(createFindResourceRequest(patient.id!, 'Procedure', 'subject'));
    chartDataRequests.push(createFindResourceRequest(patient.id!, 'Observation', 'subject'));

    console.log('Starting a transaction to retrieve chart data...');
    let result: Bundle<FhirResource> | undefined;
    try {
      result = await fhirClient.batchRequest({
        requests: chartDataRequests,
      });
    } catch (error) {
      console.log('Error fetching chart data...', error, JSON.stringify(error));
      throw new Error(`Unable to retrieve chart data for patient with ID ${patient.id}`);
    }
    console.log('Retrieved chart data...');
    console.debug('result JSON\n\n==============\n\n', JSON.stringify(result));

    const output = convertSearchResultsToResponse(result, patient.id!);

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
