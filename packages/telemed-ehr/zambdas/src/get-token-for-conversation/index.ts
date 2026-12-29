import { APIGatewayProxyResult } from 'aws-lambda';
import { ZambdaInput } from '../types';
import { SecretsKeys, getSecret } from '../shared';
import { topLevelCatch } from '../shared/errors';
import { createAppClient } from '../shared/helpers';
import { RoleType } from '../../../app/src/types/types';

const MESSAGING_ROLES: string[] = [RoleType.Administrator, RoleType.Manager, RoleType.Staff, RoleType.Provider];

export const index = async (input: ZambdaInput): Promise<APIGatewayProxyResult> => {
  const secrets = input.secrets;
  try {
    const authorization: string | undefined = input.headers?.Authorization;
    const userToken = authorization?.replace('Bearer ', '').trim();
    if (!userToken) {
      return {
        statusCode: 401,
        body: JSON.stringify({ message: 'Unauthorized' }),
      };
    }

    const user = await createAppClient(userToken, secrets).getMe();
    const userRoles: { name: string }[] = (user as any).roles ?? [];
    if (!userRoles.some((role) => MESSAGING_ROLES.includes(role.name))) {
      return {
        statusCode: 403,
        body: JSON.stringify({ message: 'User is not allowed to access conversations' }),
      };
    }

    // The token is minted for the caller's own identity, so conversation access is limited to what that user may open.
    const twilioTokenRequest = await fetch(
      `${getSecret(SecretsKeys.PROJECT_API, secrets)}/messaging/conversation/token`,
      {
        headers: {
          Authorization: `Bearer ${userToken}`,
        },
      },
    );
    if (!twilioTokenRequest.ok) {
      throw new Error(`Failed to get conversation token: ${twilioTokenRequest.status}`);
    }
    const { token } = (await twilioTokenRequest.json()) as { token: string };

    return {
      statusCode: 200,
      body: JSON.stringify({ token }),
    };
  } catch (error: any) {
    await topLevelCatch('admin-get-token-for-conversation', error, input.secrets);
    return {
      statusCode: 500,
      body: JSON.stringify({ message: 'Error getting token for conversation' }),
    };
  }
};
