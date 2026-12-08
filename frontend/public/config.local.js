// Local development settings. The deploy pipeline overwrites config.js with values
// from the infrastructure outputs. Paste the token printed by `npm run serve` in backend/.
window.APP_CONFIG = {
  apiBase: 'http://127.0.0.1:4455',
  auth: { mode: 'local', token: 'REPLACE_WITH_LOCAL_TOKEN' },
  gaMeasurementId: '',
};
