import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, Events } from 'discord.js';
import dotenv from 'dotenv';
dotenv.config = () => ({ parsed: {} });
process.env.DB_PATH = ':memory:';
process.env.DISCORD_TOKEN = 'test';
process.env.CLIENT_ID = 'test';

test('actual entrypoint gates late events and drains a command across concurrent signal and login failure', async t => {
  const priorExit = process.exitCode;
  t.after(() => { process.exitCode = priorExit; });
  let client, rejectLogin, release, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const beforeInt = new Set(process.listeners('SIGINT')), beforeTerm = new Set(process.listeners('SIGTERM'));
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  t.mock.method(Client.prototype, 'login', function () {
    client = this;
    return new Promise((_, reject) => { rejectLogin = reject; });
  });
  await import('../dist/index.js');
  const { db } = await import('../dist/db.js');
  const { commandsByName } = await import('../dist/commands/index.js');
  const signal = process.listeners('SIGTERM').find(fn => !beforeTerm.has(fn));
  t.after(() => {
    for (const fn of process.listeners('SIGINT')) if (!beforeInt.has(fn)) process.removeListener('SIGINT', fn);
    for (const fn of process.listeners('SIGTERM')) if (!beforeTerm.has(fn)) process.removeListener('SIGTERM', fn);
  });
  let destroyed = 0, closed = 0, executions = 0;
  const close = db.close.bind(db);
  t.mock.method(client, 'destroy', async () => { destroyed++; });
  t.mock.method(db, 'close', () => { closed++; close(); });
  commandsByName.set('shutdown-test', { execute: async () => {
    executions++; entered(); await pending;
    assert.equal(db.db.prepare('SELECT 1 AS n').get().n, 1, 'storage remains open until admitted command finishes');
  } });
  const route = client.listeners(Events.InteractionCreate)[0];
  const interaction = { commandName: 'shutdown-test', isAutocomplete: () => false, isMessageComponent: () => false,
    isModalSubmit: () => false, isButton: () => false, isChatInputCommand: () => true, isRepliable: () => false };
  const active = route(interaction);
  await ready;
  const stopping = signal();
  const repeated = signal();
  rejectLogin(new Error('test login rejection'));
  // No admitted callback may touch these deliberately incomplete objects.
  await client.listeners(Events.ClientReady)[0]({});
  await client.listeners(Events.GuildMemberRemove)[0]({});
  await client.listeners(Events.GuildDelete)[0]({});
  await client.listeners(Events.GuildMemberAdd)[0]({});
  await client.listeners(Events.GuildMemberUpdate)[0]({}, {});
  await route(interaction);
  assert.equal(closed, 0);
  assert.equal(destroyed, 0);
  release();
  await active;
  await Promise.all([stopping, repeated]);
  assert.equal(executions, 1);
  assert.equal(closed, 1);
  assert.equal(destroyed, 1);
  assert.equal(process.exitCode, 1);
});
