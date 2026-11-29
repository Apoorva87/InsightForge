import assert from 'node:assert/strict';
import test from 'node:test';
import { readLocalSettings } from '../local/settings.js';

test('local launcher keeps the default project and loopback endpoints', () => {
  assert.deepEqual(readLocalSettings({}), {
    project: 'edumentor-m2',
    port: 4176,
    databasePort: 55432,
    origin: 'http://127.0.0.1:4176',
    databaseUrl: 'postgresql://edumentor:edumentor-local@127.0.0.1:55432/edumentor',
  });
});

test('local launcher accepts independent project and port overrides', () => {
  const settings = readLocalSettings({
    EDUMENTOR_LOCAL_PROJECT: 'edumentor-m2c-check',
    EDUMENTOR_LOCAL_PORT: '1024',
    EDUMENTOR_LOCAL_DB_PORT: '65535',
  });
  assert.equal(settings.project, 'edumentor-m2c-check');
  assert.equal(settings.port, 1024);
  assert.equal(settings.databasePort, 65535);
  assert.equal(settings.origin, 'http://127.0.0.1:1024');
  assert.equal(new URL(settings.databaseUrl).host, '127.0.0.1:65535');
});

test('local launcher rejects invalid project names and ports', () => {
  for (const project of ['', 'other-project', 'edumentor-', 'edumentor-Test', 'edumentor-test\n']) {
    assert.throws(() => readLocalSettings({ EDUMENTOR_LOCAL_PROJECT: project }), /EDUMENTOR_LOCAL_PROJECT/);
  }
  for (const key of ['EDUMENTOR_LOCAL_PORT', 'EDUMENTOR_LOCAL_DB_PORT']) {
    for (const port of ['', '1023', '65536', '4188.5', '4e3', '4188\n']) {
      assert.throws(() => readLocalSettings({ [key]: port }), { message: key + ' must be an integer from 1024 to 65535.' });
    }
  }
});
