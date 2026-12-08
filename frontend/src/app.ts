import type { StudyTask } from '../../backend/src/server/study-report.js';
import { initAuth, type AppConfig } from './auth.js';
import { analyticsAvailable, analyticsEnabled, analyticsSession, recordEvent, setAnalyticsEnabled, startAnalytics } from './analytics.js';

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const message = element('message');
const config = window.APP_CONFIG;

function showError(error: unknown): void {
  message.textContent = error instanceof Error ? error.message : 'Something went wrong. Try again.';
}

async function start(appConfig: AppConfig): Promise<void> {
  const auth = await initAuth(appConfig);
  startAnalytics();
  if (auth.signedInNow) recordEvent('login');

  if (analyticsAvailable) {
    const analyticsChoice = element<HTMLInputElement>('analytics-choice');
    analyticsChoice.checked = analyticsEnabled();
    analyticsChoice.addEventListener('change', () => setAnalyticsEnabled(analyticsChoice.checked));
    element('analytics-controls').hidden = false;
  }

  if (!auth.account) {
    const signIn = element<HTMLButtonElement>('sign-in');
    signIn.disabled = false;
    signIn.addEventListener('click', () => {
      signIn.disabled = true;
      void auth.signIn?.().catch(error => {
        showError(error);
        signIn.disabled = false;
      });
    });
    return;
  }
  element('account-name').textContent = auth.account;
  const signOut = element<HTMLButtonElement>('sign-out');
  signOut.hidden = !auth.signOut;
  signOut.addEventListener('click', () => void auth.signOut?.().catch(showError));
  element('sign-in-panel').hidden = true;
  element('workspace').hidden = false;

  async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const token = await auth.getToken();
    const response = await fetch(appConfig.apiBase + '/api/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store',
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? 'The planner could not finish this request.');
    return result as T;
  }

  const form = element<HTMLFormElement>('task-form');
  const add = element<HTMLButtonElement>('add-task');
  const list = element('task-list');
  const count = element('task-count');
  const empty = element('empty-tasks');
  const exportButton = element<HTMLButtonElement>('export-plan');
  const checkExport = element<HTMLButtonElement>('check-export');
  const exportStatus = element('export-status');
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
  const tasks: StudyTask[] = [];
  let exportId = '';
  let csv: string | undefined;
  let exporting = false;

  function updateCount(): void {
    count.textContent = tasks.length ? tasks.filter(task => task.completed).length + ' of ' + tasks.length + ' done' : '';
    empty.hidden = tasks.length > 0;
    empty.textContent = 'Add your first study task to get started.';
    exportButton.disabled = !tasks.length || exporting;
  }

  function appendTask(task: StudyTask): void {
    const item = document.createElement('li');
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = task.completed;
    const details = document.createElement('span');
    const title = document.createElement('span');
    title.className = 'task-name';
    title.textContent = task.title;
    details.append(title);

    const date = task.dueDate ? 'Due ' + dateFormat.format(new Date(task.dueDate)) : '';
    if (task.subject || date) {
      const metadata = document.createElement('span');
      metadata.className = 'task-details';
      metadata.textContent = [task.subject, date].filter(Boolean).join(' · ');
      details.append(metadata);
    }

    box.addEventListener('change', async () => {
      message.textContent = '';
      box.disabled = true;
      try {
        const result = await api<{ completed: boolean }>('tasks/' + task.id, 'PATCH', { completed: box.checked });
        task.completed = result.completed;
        if (task.completed) recordEvent('task_completed');
        updateCount();
      } catch (error) {
        box.checked = task.completed;
        showError(error);
      } finally {
        box.disabled = false;
      }
    });
    label.append(box, details);
    item.append(label);
    list.append(item);
  }

  type Export = { status: 'pending' } | { status: 'ready'; csv: string };

  async function waitForExport(checks: number): Promise<void> {
    for (let check = 0; check < checks; check += 1) {
      const result = await api<Export>('exports/' + exportId);
      if (result.status === 'ready') {
        csv = result.csv;
        exportStatus.textContent = 'Your CSV is ready.';
        checkExport.textContent = 'Download CSV';
        return;
      }
      if (check + 1 < checks) await new Promise(resolve => window.setTimeout(resolve, 1500));
    }
    exportStatus.textContent = 'Your export is still processing. Check again in a moment.';
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    add.disabled = true;
    message.textContent = '';
    try {
      const body = Object.fromEntries(new FormData(form));
      const { task } = await api<{ task: StudyTask }>('tasks', 'POST', body);
      tasks.push(task);
      appendTask(task);
      updateCount();
      form.reset();
      form.querySelector('input')?.focus();
      recordEvent('task_created');
    } catch (error) {
      showError(error);
    } finally {
      add.disabled = false;
    }
  });

  exportButton.addEventListener('click', async () => {
    exporting = true;
    updateCount();
    exportId = '';
    csv = undefined;
    checkExport.hidden = true;
    checkExport.textContent = 'Check export';
    exportStatus.textContent = 'Preparing your export…';
    try {
      const result = await api<{ id: string }>('exports', 'POST', await analyticsSession());
      exportId = result.id;
      recordEvent('plan_exported');
      await waitForExport(8);
    } catch (error) {
      exportStatus.textContent = error instanceof Error ? error.message : 'Export failed.';
    } finally {
      checkExport.hidden = !exportId;
      exporting = false;
      updateCount();
    }
  });

  checkExport.addEventListener('click', async () => {
    if (csv !== undefined) {
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'study-plan.csv';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    checkExport.disabled = true;
    exporting = true;
    updateCount();
    try {
      await waitForExport(1);
    } catch (error) {
      exportStatus.textContent = error instanceof Error ? error.message : 'Could not check the export.';
    } finally {
      checkExport.disabled = false;
      exporting = false;
      updateCount();
    }
  });

  add.disabled = true;
  try {
    const result = await api<{ tasks: StudyTask[] }>('tasks');
    tasks.push(...result.tasks);
    tasks.forEach(appendTask);
    updateCount();
  } catch (error) {
    empty.textContent = 'Your tasks could not be loaded. Reload to try again.';
    throw error;
  } finally {
    add.disabled = false;
  }
}

if (config) void start(config).catch(showError);
else showError(new Error('The planner is missing its deployment configuration.'));
