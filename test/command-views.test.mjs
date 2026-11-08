import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';

test('configuration and statistics views import without opening configuration or a database', () => {
  const source = `
    import dotenv from 'dotenv';
    dotenv.config = () => { throw new Error('Renderer imported runtime configuration'); };
    const { renderConfig } = await import('./dist/commands/configViews.js');
    const { renderStatsPage } = await import('./dist/commands/statsViews.js');
    if (typeof renderConfig !== 'function' || typeof renderStatsPage !== 'function') process.exitCode = 1;
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
