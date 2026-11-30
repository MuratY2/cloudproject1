import { Firestore } from '@google-cloud/firestore';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { fromWebToken } from '@aws-sdk/credential-providers';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { AuditReport } from '../domain/finding.js';
import type { AuthUser } from './auth.js';
import { processedKeys, SCAN_ID, scanRecord, type ProcessedSummary, type ReportLink, type ScanRecord, type ScanStore, type StoredScan } from './store.js';

export interface CloudStoreConfig {
  /** Private S3 bucket that receives full reports. */
  readonly bucket: string;
  readonly region: string;
  /** IAM role assumed with this service's Google-signed identity token (no stored AWS keys). */
  readonly roleArn: string;
  /** Audience requested for the Google identity token; must match the role's trust policy. */
  readonly audience: string;
}

const METADATA_IDENTITY = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity';
const HISTORY_LIMIT = 20;
const LINK_SECONDS = 300;

async function googleIdentityToken(audience: string): Promise<string> {
  const url = `${METADATA_IDENTITY}?audience=${encodeURIComponent(audience)}&format=full`;
  const res = await fetch(url, { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`Metadata server returned HTTP ${res.status} for the identity token.`);
  return (await res.text()).trim();
}

/** Firestore for scan history, S3 (reached through GCP→AWS identity federation) for report objects. */
export class CloudScanStore implements ScanStore {
  private readonly db = new Firestore({ ignoreUndefinedProperties: true });
  private readonly s3: S3Client;

  constructor(private readonly config: CloudStoreConfig) {
    for (const [name, value] of Object.entries(config)) if (!value) throw new Error(`Cloud store setting ${name} is missing.`);
    this.s3 = new S3Client({
      region: config.region,
      credentials: async () => fromWebToken({
        roleArn: config.roleArn,
        roleSessionName: 'scan-api',
        webIdentityToken: await googleIdentityToken(config.audience),
        durationSeconds: 3600,
        clientConfig: { region: config.region },
      })(),
    });
  }

  private scans(user: AuthUser) { return this.db.collection('users').doc(user.id).collection('scans'); }

  async save(user: AuthUser, scanId: string, report: AuditReport, meta: { gaClientId?: string }): Promise<ScanRecord> {
    const record = scanRecord(user, scanId, report);
    await this.s3.send(new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: record.reportKey,
      Body: JSON.stringify(report),
      ContentType: 'application/json',
      Metadata: { 'user-id': user.id, 'scan-id': scanId, ...(meta.gaClientId ? { 'ga-client-id': meta.gaClientId } : {}) },
    }));
    await this.scans(user).doc(scanId).set(record);
    return record;
  }

  async list(user: AuthUser): Promise<StoredScan[]> {
    const snapshot = await this.scans(user).orderBy('createdAt', 'desc').limit(HISTORY_LIMIT).get();
    const records = snapshot.docs.map(doc => doc.data() as ScanRecord);
    return Promise.all(records.map(async record => ({ ...record, processed: await this.summary(user, record.id) })));
  }

  async reportLink(user: AuthUser, scanId: string): Promise<ReportLink | null> {
    if (!SCAN_ID.test(scanId)) return null;
    const doc = await this.scans(user).doc(scanId).get();
    if (!doc.exists) return null;
    const record = doc.data() as ScanRecord;
    const html = processedKeys(user.id, scanId).html;
    const processed = await this.exists(html);
    const command = new GetObjectCommand(processed
      ? { Bucket: this.config.bucket, Key: html, ResponseContentType: 'text/html; charset=utf-8' }
      : { Bucket: this.config.bucket, Key: record.reportKey, ResponseContentType: 'application/json' });
    return { url: await getSignedUrl(this.s3, command, { expiresIn: LINK_SECONDS }), format: processed ? 'html' : 'json' };
  }

  private async exists(key: string): Promise<boolean> {
    try { await this.s3.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: key })); return true; }
    catch (error) { if (isMissing(error)) return false; throw error; }
  }

  private async summary(user: AuthUser, scanId: string): Promise<ProcessedSummary | null> {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: processedKeys(user.id, scanId).summary }));
      return JSON.parse(await res.Body!.transformToString()) as ProcessedSummary;
    } catch (error) { if (isMissing(error)) return null; throw error; }
  }
}

function isMissing(error: unknown): boolean {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}
