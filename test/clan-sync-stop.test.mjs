import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import dotenv from 'dotenv';
import { Collection } from 'discord.js';
dotenv.config = () => ({ parsed: {} });
process.env.DB_PATH = ':memory:';
process.env.DISCORD_TOKEN = 'test';
process.env.CLIENT_ID = 'test';
const { db } = await import('../dist/db.js');
const { openfrontApi } = await import('../dist/api.js');
const { ClanSyncService } = await import('../dist/clanSync.js');
const { PacedQueue } = await import('../dist/queues.js');
after(() => db.close());
let sequence = 0;
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture() {
  const guildId = `stop-${++sequence}`;
  const config = { guild_id: guildId, clan_tag: 'ABC', member_role_id: 'rank', officer_role_id: null,
    leader_role_id: null, join_role_id: null, log_channel_id: 'log', sync_interval_mins: 10, last_sync_at: null };
  db.setGuildClanConfig(config);
  db.linkGuildUser(guildId, 'manager', 'member', `account-${sequence}`, 'Before');
  const writes = [], messages = [];
  const guild = { id: guildId, channels: { cache: new Map([['log', { isTextBased: () => true,
    send: async p => { messages.push(p); } }]]) }, members: { fetch: async options => options ? member : new Map([['member', member]]) } };
  const member = { id: 'member', guild, user: { bot: false }, roles: { cache: new Map(),
    add: async role => { writes.push(['add', role]); }, remove: async role => { writes.push(['remove', role]); } } };
  const service = new ClanSyncService({ guilds: { cache: new Map([[guildId, guild]]) } });
  service.rolePacer = new PacedQueue(0);
  return { config, guild, member, writes, messages, service };
}

for (const boundary of ['profile', 'roster', 'authorization', 'refresh']) {
  test(`stop during ${boundary} prevents subsequent role writes and success timestamps`, async t => {
    const f = fixture(), entered = deferred(), release = deferred();
    const pause = async () => { entered.resolve(); await release.promise; };
    const second = { ...f.config, clan_tag: 'DEF', member_role_id: 'second' };
    db.setGuildClanConfig(second);
    t.mock.method(openfrontApi, 'getPlayerProfile', async () => {
      if (boundary === 'profile') await pause();
      return { username: 'After', clans: [{ tag: 'ABC', role: 'member' }, { tag: 'DEF', role: 'member' }] };
    });
    const fetch = f.guild.members.fetch;
    f.guild.members.fetch = async options => {
      if (boundary === 'roster' && !options || boundary === 'refresh' && options) await pause();
      return fetch(options);
    };
    let authorizations = 0;
    const work = f.service.syncGuildClans(f.guild, [f.config, second], async () => {
      if (boundary === 'authorization' && ++authorizations === 2) await pause();
    });
    const settled = work.catch(error => error);
    await entered.promise;
    const before = f.writes.length, sent = f.messages.length;
    f.service.stopScheduler();
    release.resolve();
    await settled;
    assert.equal(f.writes.length, before);
    assert.equal(f.messages.length, sent);
    assert.equal(db.getGuildClanConfig(f.guild.id, 'ABC').last_sync_at, null);
    assert.equal(db.getGuildClanConfig(f.guild.id, 'DEF').last_sync_at, null);
    if (boundary === 'profile') assert.equal(db.getEffectiveLink(f.guild.id, 'member').openfront_username, 'Before');
  });
}

for (const fail of [false, true]) test(`stop drains an issued cleanup write and preserves restartable ${fail ? 'retry' : 'progress'}`, async t => {
  const f = fixture(), entered = deferred(), release = deferred();
  db.unlinkGuildUser(f.guild.id, 'manager', 'member');
  db.enqueueGuild(f.guild.id, 'member', ['rank', 'obsolete'], 10);
  f.member.roles.cache.set('rank', true); f.member.roles.cache.set('obsolete', true);
  f.member.roles.remove = async role => {
    entered.resolve(); await release.promise;
    if (fail) throw new Error('Discord write failed');
    f.member.roles.cache.delete(role);
  };
  t.mock.method(console, 'warn', () => {});
  const work = f.service.processRoleCleanupQueue();
  await entered.promise;
  assert.equal(typeof f.service.stop, 'function');
  const stopping = f.service.stop();
  assert.equal(f.service.stop(), stopping);
  let done = false; stopping.then(() => { done = true; });
  await Promise.resolve(); assert.equal(done, false);
  release.resolve(); await work; await stopping;
  const job = db.getJob(f.guild.id, 'member');
  assert.ok(job);
  assert.equal(job.attempts, fail ? 1 : 0);
  assert.equal(JSON.parse(job.role_ids).length, fail ? 2 : 1);
  db.finishJob(job);
});

test('stop rejects member-lock waiters without starting another profile lookup', async t => {
  const f = fixture(), entered = deferred(), release = deferred();
  let reads = 0;
  t.mock.method(openfrontApi, 'getPlayerProfile', async () => { reads++; entered.resolve(); await release.promise; return { clans: [] }; });
  const link = db.getEffectiveLink(f.guild.id, 'member');
  const first = f.service.syncMemberForClan(f.member, link, f.config).catch(e => e);
  await entered.promise;
  const waiting = f.service.syncMemberForClan(f.member, link, f.config).catch(e => e);
  f.service.stopScheduler(); release.resolve();
  await Promise.all([first, waiting]);
  assert.equal(reads, 1);
});

for (const outcome of ['saved', 'revoked', 'conflict']) test(`stop drains issued role creation with ${outcome} mapping recovery`, async () => {
  const f = fixture(), entered = deferred(), release = deferred();
  let revoked = false;
  f.guild.members.fetchMe = async () => ({ permissions: { has: () => true } });
  f.guild.roles = { fetch: async () => new Collection(), create: async options => {
    assert.equal(options.name, 'NEW clan member');
    assert.deepEqual(options.permissions, []);
    entered.resolve(); await release.promise; return { id: 'created' };
  } };
  const creation = f.service.createClanMemberMapping(f.guild, 'NEW', async () => { if (revoked) throw new Error('revoked'); });
  const result = creation.catch(error => error);
  await entered.promise;
  const stop = f.service.stop();
  let done = false; stop.then(() => { done = true; });
  await Promise.resolve(); assert.equal(done, false);
  if (outcome === 'revoked') revoked = true;
  if (outcome === 'conflict') db.setGuildClanConfig({ ...f.config, clan_tag: 'NEW', member_role_id: 'staff-choice' });
  release.resolve();
  const completed = await result;
  await stop;
  if (outcome === 'saved') {
    assert.equal(completed.member_role_id, 'created');
    assert.equal(db.getGuildClanConfig(f.guild.id, 'NEW').member_role_id, 'created');
  } else {
    assert.match(completed.message, /created.*could not save/);
    assert.equal(db.getGuildClanConfig(f.guild.id, 'NEW')?.member_role_id ?? null, outcome === 'conflict' ? 'staff-choice' : null);
  }
});
