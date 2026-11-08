import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';

test('configuration and statistics views import without opening configuration or a database', () => {
  const source = `
    import dotenv from 'dotenv';
    dotenv.config = () => { throw new Error('Renderer imported runtime configuration'); };
    const { renderConfig } = await import('./dist/commands/configViews.js');
    const { renderStatsPage } = await import('./dist/commands/statsViews.js');
    const { renderEventManagement, renderEventModal } = await import('./dist/commands/eventViews.js');
    const { renderAvailability } = await import('./dist/commands/availabilityViews.js');
    if ([renderEventManagement, renderEventModal, renderAvailability].some(value => typeof value !== 'function')) process.exitCode = 1;
    if (typeof renderConfig !== 'function' || typeof renderStatsPage !== 'function') process.exitCode = 1;
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('availability view consumes a frozen page and hides edits for another member', async () => {
  const { renderAvailability } = await import('../dist/commands/availabilityViews.js');
  const data = Object.freeze({ page: 0, selected: 'window' });
  const member = Object.freeze({ timezone: 'UTC', windows: Object.freeze([
    Object.freeze({ id: 'window', weekday: 0, startMinute: 1380, endMinute: 60 }),
  ]) });
  const own = renderAvailability('session', true, data, member);
  assert.match(own.embeds[0].toJSON().description, /23:00–01:00 \(next day\)/);
  assert.equal(own.components[0].toJSON().components[0].options[0].default, true);
  const other = renderAvailability('session', false, data, member);
  assert.deepEqual(other.components.flatMap(row => row.toJSON().components.map(c => c.label)), ['Previous', 'Next']);
});

test('event management renders recovery status and binds form IDs without runtime state', async () => {
  const { renderEventManagement, renderEventModal } = await import('../dist/commands/eventViews.js');
  const event = Object.freeze({ id: 'event', title: 'Team night', description: '', startAt: 1800000000000,
    capacity: 20, durationMinutes: 60, status: 'draft', revision: 3 });
  const jobs = Object.freeze([Object.freeze({ kind: 'event_publish', status: 'needs_review', lastError: 'Uncertain' })]);
  const result = renderEventManagement('owner-session', event, jobs, 'Local date');
  assert.match(result.embeds[0].toJSON().description, /Local date/);
  const buttons = result.components[0].toJSON().components;
  assert.equal(buttons.find(b => b.label === 'Retry / reconcile').disabled, false);
  assert.ok(buttons.every(b => b.custom_id.startsWith('evtmenu:owner-session:')));
  const modal = renderEventModal('editor', 'Edit details', [['title', 'Title', 'Team night', 100]]).toJSON();
  assert.equal(modal.custom_id, 'evtmenu:editor:save');
  assert.equal(modal.components[0].components[0].value, 'Team night');
});
