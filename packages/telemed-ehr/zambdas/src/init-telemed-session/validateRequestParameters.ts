import { InitTelemedSessionRequestParams } from 'ehr-utils';
import { ZambdaInput } from '../types';

export function validateRequestParameters(
  input: ZambdaInput,
): Pick<InitTelemedSessionRequestParams, 'appointmentId'> & Pick<ZambdaInput, 'secrets'> & { userToken: string } {
  if (!input.body) {
    throw new Error('No request body provided');
  }

  const userToken = input.headers?.Authorization?.replace('Bearer ', '');
  if (!userToken) {
    throw new Error('No caller authorization provided');
  }

  // The clinician is always the signed-in caller; any userId in the body is ignored.
  const { appointmentId } = JSON.parse(input.body);

  if (appointmentId === undefined) {
    throw new Error('These fields are required: "appointmentId"');
  }

  return {
    appointmentId: appointmentId,
    userToken,
    secrets: input.secrets,
  };
}
