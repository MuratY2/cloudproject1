import { renderCsv, type StudyReport, type StudyTask } from './study-report.js';

export interface AnalyticsSession {
  clientId: string;
  sessionId: string;
}

export type ExportResult = { status: 'pending' } | { status: 'ready'; csv: string };

export interface PlannerStore {
  list(user: string): Promise<StudyTask[]>;
  add(user: string, task: StudyTask): Promise<void>;
  complete(user: string, id: string, completed: boolean): Promise<boolean>;
  export(user: string, id: string, report: StudyReport, analytics?: AnalyticsSession): Promise<void>;
  report(user: string, id: string): Promise<ExportResult | null>;
}

export class MemoryPlannerStore implements PlannerStore {
  private readonly tasks = new Map<string, StudyTask>();
  private readonly reports = new Map<string, string>();

  async list(user: string): Promise<StudyTask[]> {
    return [...this.tasks].filter(([key]) => key.startsWith(user + '/')).map(([, task]) => task);
  }

  async add(user: string, task: StudyTask): Promise<void> {
    this.tasks.set(user + '/' + task.id, task);
  }

  async complete(user: string, id: string, completed: boolean): Promise<boolean> {
    const key = user + '/' + id;
    const task = this.tasks.get(key);
    if (!task) return false;
    this.tasks.set(key, { ...task, completed });
    return true;
  }

  async export(user: string, id: string, report: StudyReport): Promise<void> {
    this.reports.set(user + '/' + id, renderCsv(report));
  }

  async report(user: string, id: string): Promise<ExportResult | null> {
    const csv = this.reports.get(user + '/' + id);
    return csv === undefined ? null : { status: 'ready', csv };
  }
}
