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
      message.textContent = '';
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
  element('task-toolbar').after(message);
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
  const toggleForm = element<HTMLButtonElement>('toggle-task-form');
  const taskActionLabel = element('task-action-label');
  const cancel = element<HTMLButtonElement>('cancel-task');
  const filter = element<HTMLSelectElement>('task-filter');
  const list = element('task-list');
  const count = element('task-count');
  const empty = element('empty-tasks');
  const exportButton = element<HTMLButtonElement>('export-plan');
  const checkExport = element<HTMLButtonElement>('check-export');
  const exportStatus = element('export-status');
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
  const tasks: Array<{ task: StudyTask; row: HTMLLIElement }> = [];
  let loadState: 'loading' | 'failed' | 'ready' = 'loading';
  let exportId = '';
  let csv: string | undefined;
  let exporting = false;

  function updateView(): void {
    const view = filter.value;
    const completed = tasks.filter(({ task }) => task.completed).length;
    const summary = view === 'done' ? completed + ' completed'
      : view === 'open' ? (tasks.length - completed) + ' to do'
        : completed + ' of ' + tasks.length + ' completed';
    count.textContent = tasks.length ? summary : '';
    for (const { task, row } of tasks) {
      const hide = view !== 'all' && task.completed !== (view === 'done');
      if (hide && row.contains(document.activeElement)) filter.focus();
      row.hidden = hide;
    }
    empty.hidden = tasks.some(({ row }) => !row.hidden);
    if (loadState === 'ready') {
      empty.textContent = view === 'open' ? 'Nothing to do.' : view === 'done' ? 'No completed tasks.' : 'No tasks yet.';
    }
    exportButton.disabled = !tasks.length || exporting;
  }

  function setFormOpen(open: boolean): void {
    form.hidden = !open;
    taskActionLabel.textContent = open ? 'Close form' : 'Add task';
    toggleForm.setAttribute('aria-expanded', String(open));
    if (open) form.querySelector('input')?.focus();
    else toggleForm.focus();
  }

  filter.addEventListener('change', updateView);
  toggleForm.addEventListener('click', () => setFormOpen(form.hidden));
  cancel.addEventListener('click', () => {
    form.reset();
    setFormOpen(false);
  });
  form.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !add.disabled) {
      event.preventDefault();
      cancel.click();
    }
  });

  function appendTask(task: StudyTask): void {
    const item = document.createElement('li');
    const label = document.createElement('label');
    label.className = 'task-row';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = task.completed;
    const details = document.createElement('span');
    const name = document.createElement('span');
    name.className = 'task-name';
    name.textContent = task.title;
    details.append(name);
    if (task.subject) {
      const subject = document.createElement('span');
      subject.className = 'task-subject';
      subject.textContent = task.subject;
      details.append(subject);
    }
    label.append(box, details);
    if (task.dueDate) {
      const date = document.createElement('time');
      date.className = 'task-date';
      date.dateTime = task.dueDate;
      date.textContent = dateFormat.format(new Date(task.dueDate));
      label.append(date);
    }

    box.addEventListener('change', async () => {
      message.textContent = '';
      const hadFocus = document.activeElement === box;
      box.disabled = true;
      try {
        const result = await api<{ completed: boolean }>('tasks/' + task.id, 'PATCH', { completed: box.checked });
        task.completed = result.completed;
        if (task.completed) recordEvent('task_completed');
        updateView();
      } catch (error) {
        box.checked = task.completed;
        showError(error);
      } finally {
        box.disabled = false;
        if (hadFocus && document.activeElement === document.body) (item.hidden ? filter : box).focus();
      }
    });
    item.append(label);
    list.append(item);
    tasks.push({ task, row: item });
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
    cancel.disabled = true;
    toggleForm.disabled = true;
    message.textContent = '';
    try {
      const body = Object.fromEntries(new FormData(form));
      const { task } = await api<{ task: StudyTask }>('tasks', 'POST', body);
      appendTask(task);
      loadState = 'ready';
      if (filter.value === 'done') filter.value = 'open';
      updateView();
      form.reset();
      recordEvent('task_created');
    } catch (error) {
      showError(error);
      return;
    } finally {
      add.disabled = false;
      cancel.disabled = false;
      toggleForm.disabled = false;
    }
    setFormOpen(false);
  });

  exportButton.addEventListener('click', async () => {
    exporting = true;
    updateView();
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
      updateView();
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
    updateView();
    try {
      await waitForExport(1);
    } catch (error) {
      exportStatus.textContent = error instanceof Error ? error.message : 'Could not check the export.';
    } finally {
      checkExport.disabled = false;
      exporting = false;
      updateView();
    }
  });

  add.disabled = true;
  try {
    const result = await api<{ tasks: StudyTask[] }>('tasks');
    result.tasks.forEach(appendTask);
    loadState = 'ready';
    updateView();
  } catch (error) {
    loadState = 'failed';
    empty.textContent = 'Your tasks could not be loaded. Reload to try again.';
    throw error;
  } finally {
    add.disabled = false;
  }
}

if (config) void start(config).catch(showError);
else showError(new Error('The planner is missing its deployment configuration.'));
