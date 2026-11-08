import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import dotenv from 'dotenv';
dotenv.config = () => ({ parsed: {} });
process.env.DB_PATH = ':memory:';
process.env.DISCORD_TOKEN = 'test';
process.env.CLIENT_ID = 'test';
const { db } = await import('../dist/db.js');
const { openfrontApi } = await import('../dist/api.js');
const { runClanAutosync } = await import('../dist/commands/clanAutosync.js');
after(() => db.close());
let sequence = 0;
function fixture(t, tags = ['ABC', 'DEF']) {
  const id = `discover-${++sequence}`, calls = [], created = [], synced = [];
  const member = { id: `${id}-human`, user: { bot: false } };
  const bot = { id: `${id}-bot`, user: { bot: true } };
  const members = new Map([[member.id, member], [bot.id, bot]]);
  const guild = { id, members: { cache: members, fetch: async () => new Map(members) } };
  for (const user of [member.id, bot.id, `${id}-outside`]) db.linkUser(user, `${user}-account`, null, 'profile_discord');
  t.mock.method(openfrontApi, 'getPlayerProfile', async (account) => {
    calls.push(account); return { clans: tags.map(tag => ({ tag, role: 'member' })) };
  });
  t.mock.method(openfrontApi, 'clanExists', async () => true);
  const sync = { createClanMemberMapping: async (_guild, tag, authorize) => {
    await authorize(); created.push(tag); return { guild_id: id, clan_tag: tag };
  }, syncGuildClans: async (_guild, configs, authorize) => {
    await authorize(); synced.push(...configs.map(c => c.clan_tag)); return configs.map(config => ({ config, results: [] }));
  } };
  return { guild, member, members, calls, created, synced, sync };
}

test('blank filters discover and deduplicate clans from linked humans in this server', async t => {
  const f = fixture(t, ['ABC', 'DEF', 'ABC']);
  await runClanAutosync(f.guild, '', '', f.sync, async () => {});
  assert.deepEqual(f.created, ['ABC', 'DEF']);
  assert.deepEqual(f.synced, ['ABC', 'DEF']);
  assert.deepEqual(f.calls, [`${f.member.id}-account`]);
});

test('whitelist only filters discovered clans and blacklist takes precedence', async t => {
  const f = fixture(t);
  await runClanAutosync(f.guild, 'abc DEF XYZ', 'def', f.sync, async () => {});
  assert.deepEqual(f.created, ['ABC']);
  assert.deepEqual(f.synced, ['ABC']);
});

test('undiscovered whitelist tags never create mappings', async t => {
  const f = fixture(t);
  await assert.rejects(runClanAutosync(f.guild, 'XYZ', '', f.sync, async () => {}), /no.*clan|no.*match/i);
  assert.deepEqual(f.created, []);
});

for (const change of ['unlink', 'depart', 'unavailable']) test(`discovery ${change} prevents provisioning from stale or incomplete evidence`, async t => {
  const f = fixture(t);
  t.mock.method(openfrontApi, 'getPlayerProfile', async () => {
    if (change === 'unlink') db.unlinkUser(f.member.id);
    if (change === 'depart') f.members.delete(f.member.id);
    return change === 'unavailable' ? null : { clans: [{ tag: 'ABC', role: 'member' }] };
  });
  await assert.rejects(runClanAutosync(f.guild, 'ABC', '', f.sync, async () => {}));
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.synced, []);
});

test('more than ten discovered clans requires narrowing filters before any provisioning', async t => {
  const f = fixture(t, Array.from({ length: 11 }, (_, n) => `A${n}`));
  await assert.rejects(runClanAutosync(f.guild, '', '', f.sync, async () => {}), /10 clans/);
  assert.deepEqual(f.created, []);
});
