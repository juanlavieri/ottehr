import { BatchInputDeleteRequest } from '@zapehr/sdk';
import { ChartAccessDeniedError, ChartResourceIds } from '../shared/chart-data-access';

export function deleteResourceRequest(
  resourceType: string,
  resourceId: string | undefined,
  encounterResourceIds: ChartResourceIds,
): BatchInputDeleteRequest {
  if (resourceId === undefined || !encounterResourceIds.has(resourceType, resourceId)) {
    throw new ChartAccessDeniedError();
  }
  return { method: 'DELETE', url: `/${resourceType}/${resourceId}` };
}
