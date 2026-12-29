import { User } from '@zapehr/sdk';

export interface AccessPolicyRule {
  resource: string | string[];
  action: string | string[];
  effect: string;
}

type UserWithRoles = User & { roles?: { id: string; name?: string }[] };

export async function getRoleId(roleName: string, token: string, projectApiUrl: string): Promise<string> {
  const headers = {
    accept: 'application/json',
    'content-type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  const existingRolesResponse = await fetch(`${projectApiUrl}/iam/role`, {
    method: 'GET',
    headers: headers,
  });
  const existingRoles = await existingRolesResponse.json();
  const roleId = existingRoles.find((existingRole: any) => existingRole.name === roleName)?.id;

  if (!roleId) {
    throw new Error('Role not found');
  }

  return roleId;
}

export async function getUserAccessPolicyRules(
  user: User,
  token: string,
  projectApiUrl: string,
): Promise<AccessPolicyRule[]> {
  const rules: AccessPolicyRule[] = [...(user.accessPolicy?.rule ?? [])];
  const roleIds = new Set(((user as UserWithRoles).roles ?? []).map((role) => role.id));
  if (roleIds.size === 0) {
    return rules;
  }

  const rolesResponse = await fetch(`${projectApiUrl}/iam/role`, {
    method: 'GET',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
  });
  if (!rolesResponse.ok) {
    throw new Error(`Failed to load roles: ${rolesResponse.statusText}`);
  }
  const roles: { id: string; accessPolicy?: { rule?: AccessPolicyRule[] } }[] = await rolesResponse.json();
  roles.filter((role) => roleIds.has(role.id)).forEach((role) => rules.push(...(role.accessPolicy?.rule ?? [])));
  return rules;
}

const matchesPattern = (patterns: string | string[], value: string): boolean =>
  (Array.isArray(patterns) ? patterns : [patterns]).some((pattern) =>
    pattern.endsWith('*') ? value.startsWith(pattern.slice(0, -1)) : pattern === value,
  );

export function accessPolicyAllows(rules: AccessPolicyRule[], action: string, resource: string): boolean {
  const matching = rules.filter(
    (rule) => matchesPattern(rule.action, action) && matchesPattern(rule.resource, resource),
  );
  return matching.some((rule) => rule.effect === 'Allow') && !matching.some((rule) => rule.effect === 'Deny');
}
