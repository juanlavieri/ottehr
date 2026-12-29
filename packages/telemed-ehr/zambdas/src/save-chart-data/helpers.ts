import { BatchInputPostRequest, BatchInputPutRequest } from '@zapehr/sdk';
import { Bundle, FhirResource } from 'fhir/r4';
import { ChartDataFields, SaveChartDataResponse, mapResourceToChartDataFields } from 'ehr-utils';
import { ChartResourceIds } from '../shared/chart-data-access';

/**
 * Client-supplied ids are only honoured when they were verified to belong to the encounter being charted;
 * anything else is saved as a new resource so it cannot overwrite another chart's data.
 */
export function saveOrUpdateResourceRequest(
  resource: FhirResource,
  encounterResourceIds: ChartResourceIds,
): BatchInputPutRequest | BatchInputPostRequest {
  if (resource.id !== undefined && encounterResourceIds.has(resource.resourceType, resource.id)) {
    return {
      method: 'PUT',
      url: `/${resource.resourceType}/${resource.id}`,
      resource,
    };
  }
  return {
    method: 'POST',
    url: `/${resource.resourceType}`,
    resource: { ...resource, id: undefined },
  };
}

export const validateBundleAndExtractSavedChartData = (bundle: Bundle, patientId: string): SaveChartDataResponse => {
  const entries = bundle.entry ?? [];

  let chartDataFields: ChartDataFields = {
    procedures: [],
    medications: [],
    conditions: [],
    allergies: [],
  };

  entries.forEach((entry) => {
    if (entry.resource) {
      chartDataFields = mapResourceToChartDataFields(chartDataFields, entry.resource);
    }
  });

  return { ...chartDataFields, patientId };
};
