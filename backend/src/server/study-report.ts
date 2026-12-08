export interface StudyTask {
  id: string;
  title: string;
  subject: string;
  dueDate: string;
  completed: boolean;
  createdAt: string;
}

export interface StudyReport {
  createdAt: string;
  tasks: StudyTask[];
}

function csvCell(value: string): string {
  const safe = /^[\s\uFEFF]*[=+\-@]/u.test(value) || /^[\t\r\n]/u.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function renderCsv(report: StudyReport): string {
  return [
    'Task,Subject,Due date,Status',
    ...report.tasks.map(task => [task.title, task.subject, task.dueDate, task.completed ? 'Done' : 'To do'].map(csvCell).join(',')),
  ].join('\r\n') + '\r\n';
}
