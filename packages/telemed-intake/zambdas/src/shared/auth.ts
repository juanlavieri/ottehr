import { User } from '@zapehr/sdk';
import { createAppClient, getAuth0Token } from 'ottehr-utils';
import { Secrets, SecretsKeys, getSecret } from 'ottehr-utils';

export async function getM2MClientToken(secrets: Secrets | null): Promise<string> {
  const clientIdKey = SecretsKeys.TELEMED_CLIENT_ID;
  const secretIdKey = SecretsKeys.TELEMED_CLIENT_SECRET;

  return getAuth0Token({
    clientIdKey,
    secretIdKey,
    secrets,
  });
}

// EHR roles that may book visits on behalf of patients (the EHR's add-patient page)
const STAFF_ROLE_NAMES = ['Administrator', 'Manager', 'Staff', 'Provider'];

export function isStaffUser(user: User): boolean {
  // /user/me returns the user's project roles, which the SDK's User type does not declare
  const roles: { name?: string }[] = (user as User & { roles?: { name?: string }[] }).roles ?? [];
  return roles.some((role) => !!role.name && STAFF_ROLE_NAMES.includes(role.name));
}

export async function getUser(token: string, secrets: Secrets | null): Promise<User> {
  const appClient = createAppClient(token, getSecret(SecretsKeys.PROJECT_API, secrets));
  console.log(token);
  const user = await appClient.getMe();
  return user;
}
