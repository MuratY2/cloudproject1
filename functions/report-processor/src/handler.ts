import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import type { AuditReport } from '../../../backend/src/domain/finding.js';
import { parseReportKey, renderHtml, summarize } from './process.js';

interface S3EventRecord { s3: { bucket: { name: string }; object: { key: string } } }
interface S3Event { Records?: S3EventRecord[] }

const s3 = new S3Client({});
const secrets = new SecretsManagerClient({});
let gaSecret: Promise<string> | null = null;

/** Triggered by s3:ObjectCreated on reports/*.json. Writes a summary and an HTML report under processed/. */
export async function handler(event: S3Event): Promise<void> {
  for (const record of event.Records ?? []) {
    const bucket = record.s3.bucket.name;
    const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
    const location = parseReportKey(key);
    if (!location) { console.warn(JSON.stringify({ message: 'Ignored object outside reports/<user>/<scan>.json', key })); continue; }

    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const report = JSON.parse(await object.Body!.transformToString()) as AuditReport;
    const summary = summarize(report, new Date());

    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: location.htmlKey, Body: renderHtml(report, summary), ContentType: 'text/html; charset=utf-8' }));
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: location.summaryKey, Body: JSON.stringify(summary), ContentType: 'application/json' }));
    console.log(JSON.stringify({ message: 'Report processed', scanId: location.scanId, riskLevel: summary.riskLevel }));

    const clientId = object.Metadata?.['ga-client-id'];
    if (clientId) await sendAnalyticsEvent(clientId, summary).catch(error => console.warn(JSON.stringify({ message: 'GA4 event not sent', error: String(error) })));
  }
}

/** Server-side GA4 event through the Measurement Protocol; its API secret is read from Secrets Manager. */
async function sendAnalyticsEvent(clientId: string, summary: ReturnType<typeof summarize>): Promise<void> {
  const measurementId = process.env['GA_MEASUREMENT_ID'];
  const secretArn = process.env['GA_API_SECRET_ARN'];
  if (!measurementId || !secretArn) return;
  gaSecret ??= secrets.send(new GetSecretValueCommand({ SecretId: secretArn })).then(r => r.SecretString ?? '');
  const apiSecret = await gaSecret;
  if (!apiSecret) return;
  const url = `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;
  const res = await fetch(url, {
    method: 'POST',
    body: JSON.stringify({ client_id: clientId, events: [{ name: 'report_processed', params: { risk_level: summary.riskLevel, readable_tables: summary.readableTables } }] }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`Measurement Protocol returned HTTP ${res.status}`);
}
