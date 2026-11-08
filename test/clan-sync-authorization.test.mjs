import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import dotenv from 'dotenv';
dotenv.config = () => ({ parsed: {} });
process.env.DB_PATH = ':memory:';
process.env.DISCORD_TOKEN = 'test';
process.env.CLIENT_ID = 'test';
const { db } = await import('../dist/db.js');
const { openfrontApi } = await import('../dist/api.js');
const { ClanSyncService } = await import('../dist/clanSync.js');
const { PacedQueue } = await import('../dist/queues.js');
after(() => db.close());

for (const boundary of ['roster', 'role', 'summary']) {
  for (const reason of ['permission revoked', 'menu expired']) {
    test(`autosync stops after ${reason} during ${boundary}`, async t => {
      const guildId = `authorization-${boundary}-${reason}`;
      const config = { guild_id: guildId, clan_tag: 'ABC', member_role_id: 'rank', officer_role_id: null,
        leader_role_id: null, join_role_id: 'approval', log_channel_id: 'log', sync_interval_mins: 10, last_sync_at: null };
      db.setGuildClanConfig(config);
      db.linkGuildUser(guildId, 'manager', 'member', 'account', 'Player');
      let revoked = false, fetches = 0, sends = 0;
      let release, entered;
      const ready = new Promise(resolve => { entered = resolve; });
      const pause = () => { entered(); return new Promise(resolve => { release = resolve; }); };
      const guild = { id: guildId, channels: { cache: new Map([['log', {
        isTextBased: () => true, send: async () => { sends++; if (boundary === 'summary') await pause(); },
      }]]) }, members: { fetch: async () => {
        if (++fetches === 2 && boundary === 'roster') await pause();
        return new Map([['member', member]]);
      } } };
      const member = { id: 'member', guild, user: { bot: false }, roles: { cache: new Map([['approval', true]]),
        add: async () => { if (boundary === 'role') await pause(); }, remove: async () => {} } };
      t.mock.method(openfrontApi, 'getPlayerProfile', async () => ({ clans: boundary === 'role' ? [{ tag: 'ABC', role: 'member' }] : [] }));
      const service = new ClanSyncService({ guilds: { cache: new Map([[guildId, guild]]) } });
      service.rolePacer = new PacedQueue(0);
      const work = service.syncGuildClans(guild, [config], async () => { if (revoked) throw new Error(reason); });
      const rejected = assert.rejects(work, /access|session|stopped/i);
      await ready;
      revoked = true;
      release();
      await rejected;
      assert.equal(sends, boundary === 'summary' ? 1 : 0);
      assert.equal(db.getGuildClanConfig(guildId, 'ABC').last_sync_at, null);
    });
  }
}

test('final authorization rechecks the mapping before a summary or successful timestamp', async t => {
  const guildId = 'authorization-mapping-change';
  const config = { guild_id: guildId, clan_tag: 'ABC', member_role_id: 'rank', officer_role_id: null,
    leader_role_id: null, join_role_id: 'approval', log_channel_id: 'log', sync_interval_mins: 10, last_sync_at: null };
  db.setGuildClanConfig(config);
  let fetched = 0, sends = 0;
  const guild = { id: guildId, channels: { cache: new Map([['log', { isTextBased: () => true, send: async () => { sends++; } }]]) },
    members: { fetch: async () => { fetched++; return new Map([['member', member]]); } } };
  const member = { id: 'member', guild, user: { bot: false }, roles: { cache: new Map([['approval', true]]) } };
  t.mock.method(openfrontApi, 'getPlayerProfile', async () => ({ clans: [] }));
  const service = new ClanSyncService({ guilds: { cache: new Map() } });
  await service.syncGuildClans(guild, [config], async () => {
    if (fetched === 2) db.setGuildClanConfig({ ...config, log_channel_id: 'replacement' });
  });
  assert.equal(sends, 0);
  assert.equal(db.getGuildClanConfig(guildId, 'ABC').last_sync_at, null);
});

for (const change of ['depart', 'approval removed']) test(`pending invites use current cached membership after final authorization (${change})`, async () => {
  const guildId = `authorization-live-roster-${change}`;
  const config = { guild_id: guildId, clan_tag: 'ABC', member_role_id: 'rank', officer_role_id: null,
    leader_role_id: null, join_role_id: 'approval', log_channel_id: 'log', sync_interval_mins: 10, last_sync_at: null };
  db.setGuildClanConfig(config);
  let fetched = 0, sends = 0;
  const current = new Map();
  const guild = { id: guildId, channels: { cache: new Map([['log', { isTextBased: () => true, send: async () => { sends++; } }]]) },
    members: { cache: current, fetch: async () => { fetched++; return new Map(current); } } };
  const member = { id: 'member', guild, user: { bot: false }, roles: { cache: new Map([['approval', true]]) } };
  current.set(member.id, member);
  const service = new ClanSyncService({ guilds: { cache: new Map() } });
  await service.syncGuildClans(guild, [config], async () => {
    if (fetched !== 2) return;
    if (change === 'depart') current.delete(member.id);
    else current.set(member.id, { ...member, roles: { cache: new Map() } });
  });
  assert.equal(sends, 0);
});
