import { Firestore } from '@google-cloud/firestore';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { fromWebToken } from '@aws-sdk/credential-providers';
import type { StudyReport, StudyTask } from './study-report.js';
import type { AnalyticsSession, ExportResult, PlannerStore } from './store.js';

interface CloudStoreConfig {
  bucket: string;
  region: string;
  roleArn: string;
  audience: string;
}

async function googleIdentityToken(audience: string): Promise<string> {
  const url = new URL('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity');
  url.searchParams.set('audience', audience);
  url.searchParams.set('format', 'full');
  const response = await fetch(url, {
    headers: { 'Metadata-Flavor': 'Google' },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`Google identity request returned HTTP ${response.status}.`);
  return (await response.text()).trim();
}

function missingObject(error: unknown): boolean {
  return (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode === 404;
}

export class CloudPlannerStore implements PlannerStore {
  private readonly db = new Firestore();
  private readonly s3: S3Client;

  constructor(private readonly config: CloudStoreConfig) {
    for (const [name, value] of Object.entries(config)) {
      if (!value) throw new Error(`Cloud store setting ${name} is missing.`);
    }
    this.s3 = new S3Client({
      region: config.region,
      credentials: async () => fromWebToken({
        roleArn: config.roleArn,
        roleSessionName: 'study-planner',
        webIdentityToken: await googleIdentityToken(config.audience),
        durationSeconds: 3600,
        clientConfig: { region: config.region },
      })(),
    });
  }

  private tasks(user: string) {
    return this.db.collection('users').doc(user).collection('tasks');
  }

  async list(user: string): Promise<StudyTask[]> {
    const snapshot = await this.tasks(user).orderBy('createdAt', 'asc').get();
    return snapshot.docs.map(doc => doc.data() as StudyTask);
  }

  async add(user: string, task: StudyTask): Promise<void> {
    await this.tasks(user).doc(task.id).create(task);
  }

  async complete(user: string, id: string, completed: boolean): Promise<boolean> {
    try {
      await this.tasks(user).doc(id).update({ completed });
      return true;
    } catch (error) {
      if ((error as { code?: number } | null)?.code === 5) return false;
      throw error;
    }
  }

  async export(user: string, id: string, report: StudyReport, analytics?: AnalyticsSession): Promise<void> {
    await this.s3.send(new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: `reports/${user}/${id}.json`,
      Body: JSON.stringify(report),
      ContentType: 'application/json',
      ...(analytics ? { Metadata: { 'ga-client-id': analytics.clientId, 'ga-session-id': analytics.sessionId } } : {}),
    }));
  }

  async report(user: string, id: string): Promise<ExportResult | null> {
    const Bucket = this.config.bucket;
    try {
      const csv = await this.s3.send(new GetObjectCommand({ Bucket, Key: `processed/${user}/${id}.csv` }));
      return { status: 'ready', csv: await csv.Body!.transformToString() };
    } catch (error) {
      if (!missingObject(error)) throw error;
    }
    try {
      await this.s3.send(new HeadObjectCommand({ Bucket, Key: `reports/${user}/${id}.json` }));
      return { status: 'pending' };
    } catch (error) {
      if (missingObject(error)) return null;
      throw error;
    }
  }
}
