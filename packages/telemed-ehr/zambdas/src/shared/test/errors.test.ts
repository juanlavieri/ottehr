import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { topLevelCatch } from '../errors';
import { Secrets } from '../../types';

vi.mock('@sendgrid/mail', () => ({
  default: {
    setApiKey: vi.fn(),
    send: vi.fn(async () => [{ statusCode: 202, body: '' }]),
  },
}));

const CONFIGURED_WEBHOOK = 'https://hooks.example.test/configured';
const REQUEST_TOKEN = 'placeholder-request-token';
const PATIENT_ID = 'placeholder-patient-id';

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('ok', { status: 200 }));

const errorWithRequestDetails = (): Error =>
  Object.assign(new Error(`appointment lookup failed for ${PATIENT_ID}`), {
    requestBody: { authorization: REQUEST_TOKEN, patientId: PATIENT_ID },
  });

const secretsFor = (environment: string, slackWebhookUrl?: string): Secrets => ({
  ENVIRONMENT: environment,
  SENDGRID_API_KEY: 'placeholder-sendgrid-key',
  URGENT_CARE_SENDGRID_ERROR_EMAIL_TEMPLATE_ID: 'placeholder-template',
  ...(slackWebhookUrl !== undefined ? { SLACK_WEBHOOK_URL: slackWebhookUrl } : {}),
});

describe('topLevelCatch Slack alert', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    fetchMock.mockClear();
    vi.unstubAllGlobals();
  });

  test.each(['production', 'staging'])('posts %s alerts only to the configured SLACK_WEBHOOK_URL', async (env) => {
    await topLevelCatch('admin-get-appointments', errorWithRequestDetails(), secretsFor(env, CONFIGURED_WEBHOOK));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(CONFIGURED_WEBHOOK);
  });

  test.each(['production', 'staging'])('keeps error details out of the %s alert text', async (env) => {
    await topLevelCatch('admin-get-appointments', errorWithRequestDetails(), secretsFor(env, CONFIGURED_WEBHOOK));

    const body = String(fetchMock.mock.calls[0][1]?.body);
    expect(body).toContain('admin-get-appointments');
    expect(body).not.toContain(REQUEST_TOKEN);
    expect(body).not.toContain(PATIENT_ID);
  });

  test.each([undefined, ''])('skips the Slack alert when SLACK_WEBHOOK_URL is %j', async (url) => {
    await topLevelCatch('admin-get-appointments', errorWithRequestDetails(), secretsFor('production', url));

    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('does not alert outside staging and production', async () => {
    await topLevelCatch('admin-get-appointments', errorWithRequestDetails(), secretsFor('dev', CONFIGURED_WEBHOOK));

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
