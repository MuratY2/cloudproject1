import { broadcastResponseToMainFrame } from '@azure/msal-browser/redirect-bridge';

void broadcastResponseToMainFrame().catch(() => {
  const status = document.getElementById('auth-status');
  if (status) status.textContent = 'Sign-in could not finish. Return to the planner and try again.';
});
