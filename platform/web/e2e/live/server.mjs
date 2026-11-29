import { startIntegrationApi } from '../integration-api.mjs';

const api = await startIntegrationApi(Number(process.argv[2]));
process.once('SIGTERM', () => api.close());
