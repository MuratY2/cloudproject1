import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { renderCsv, type StudyReport } from '../../../backend/src/server/study-report.js';

interface S3EventRecord { s3: { bucket: { name: string }; object: { key: string } } }
interface S3Event { Records?: S3EventRecord[] }

const s3 = new S3Client({});
const secrets = new SecretsManagerClient({});
let gaSecret: string | undefined;

export async function handler(event: S3Event): Promise<void> {
  for (const record of event.Records ?? []) {
    const Bucket = record.s3.bucket.name;
    const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
    const outputKey = processedKey(key);
    if (!outputKey) continue;

    const object = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
    const report = JSON.parse(await object.Body!.transformToString()) as StudyReport;
    try {
      await s3.send(new PutObjectCommand({
        Bucket,
        Key: outputKey,
        Body: renderCsv(report),
        ContentType: 'text/csv; charset=utf-8',
        IfNoneMatch: '*',
      }));
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode === 412) continue;
      throw error;
    }
    console.log('Study plan export processed.');

    const clientId = object.Metadata?.['ga-client-id'];
    const sessionId = object.Metadata?.['ga-session-id'];
    if (clientId && sessionId) {
      await sendAnalyticsEvent(clientId, sessionId).catch(() => console.warn('GA4 processing event could not be sent.'));
    }
  }
}

export function processedKey(key: string): string | null {
  const guid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
  const location = new RegExp('^reports/(' + guid + ')/(' + guid + ')\\.json$').exec(key);
  return location ? 'processed/' + location[1] + '/' + location[2] + '.csv' : null;
}

async function sendAnalyticsEvent(clientId: string, sessionId: string): Promise<void> {
  const measurementId = process.env['GA_MEASUREMENT_ID'];
  const secretArn = process.env['GA_API_SECRET_ARN'];
  if (!measurementId || !secretArn) return;

  gaSecret ??= (await secrets.send(new GetSecretValueCommand({ SecretId: secretArn }))).SecretString;
  if (!gaSecret) return;
  const url = new URL('https://region1.google-analytics.com/mp/collect');
  url.searchParams.set('measurement_id', measurementId);
  url.searchParams.set('api_secret', gaSecret);

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      events: [{ name: 'plan_export_processed', params: { session_id: Number(sessionId), engagement_time_msec: 1 } }],
    }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error('GA4 rejected the processing event.');
}
