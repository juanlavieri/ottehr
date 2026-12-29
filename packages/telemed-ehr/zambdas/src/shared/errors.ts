import { DateTime } from 'luxon';
import { Secrets } from '../types';
import { SecretsKeys, getSecret } from './secrets';
import sendgrid from '@sendgrid/mail';

export async function topLevelCatch(zambda: string, error: any, secrets: Secrets | null): Promise<void> {
  console.error(`Top level catch block in ${zambda}: \n ${error} \n Error stringified: ${JSON.stringify(error)}`);
  await sendErrors(zambda, error, secrets);
}

const getSlackWebhookUrl = (secrets: Secrets | null): string | undefined => {
  const url = secrets != null ? secrets[SecretsKeys.SLACK_WEBHOOK_URL] : process.env[SecretsKeys.SLACK_WEBHOOK_URL];
  return url || undefined;
};

// Error text and serialized fields can carry request bodies, tokens and patient data,
// so only the error's class name is posted; full details stay in the zambda logs.
const describeErrorType = (error: any): string => {
  const name = error instanceof Error ? error.constructor?.name || error.name : typeof error;
  return /^[\w.]{1,64}$/.test(name) ? name : 'Unknown';
};

const sendSlackAlert = async (
  zambda: string,
  error: any,
  environment: string,
  secrets: Secrets | null,
): Promise<void> => {
  const url = getSlackWebhookUrl(secrets);
  if (!url) {
    console.warn(`${SecretsKeys.SLACK_WEBHOOK_URL} is not set, skipping Slack error alert`);
    return;
  }

  console.log('Sending error message to Slack');
  await fetch(url, {
    method: 'POST',
    body: JSON.stringify({
      text: `Alert in ${environment} zambda ${zambda}: ${describeErrorType(error)}. See the zambda logs for details.`,
    }),
  });
};

const sendErrors = async (zambda: string, error: any, secrets: Secrets | null): Promise<void> => {
  const ENVIRONMENT = getSecret(SecretsKeys.ENVIRONMENT, secrets);
  // Only fires in staging and production
  if (!['staging', 'production'].includes(ENVIRONMENT)) {
    return;
  }

  await sendSlackAlert(zambda, error, ENVIRONMENT, secrets);

  const SENDGRID_API_KEY = getSecret(SecretsKeys.SENDGRID_API_KEY, secrets);
  const SENDGRID_ERROR_EMAIL_TEMPLATE_ID = getSecret(SecretsKeys.URGENT_CARE_SENDGRID_ERROR_EMAIL_TEMPLATE_ID, secrets);

  console.log('Sending error email');
  sendgrid.setApiKey(SENDGRID_API_KEY);

  // TODO confirm details
  const email = 'support@ottehr.com';
  const emailConfiguration = {
    to: email,
    from: {
      email: email,
      name: 'Ottehr',
    },
    replyTo: email,
    templateId: SENDGRID_ERROR_EMAIL_TEMPLATE_ID,
    dynamic_template_data: {
      environment: ENVIRONMENT,
      errorMessage: `Error in ${zambda}.\n${error}.\nError stringified: ${JSON.stringify(error)}`,
      timestamp: DateTime.now().setZone('UTC').toFormat("EEEE, MMMM d, yyyy 'at' h:mm a ZZZZ"),
    },
  };

  try {
    const sendResult = await sendgrid.send(emailConfiguration);
    console.log(
      `Details of successful sendgrid send: statusCode, ${sendResult[0].statusCode}. body, ${JSON.stringify(
        sendResult[0].body,
      )}`,
    );
  } catch (error) {
    console.error(`Error sending email to ${email}: ${JSON.stringify(error)}`);
    // Re-throw error so caller knows we failed.
    throw error;
  }
};
