import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { MessageFlags } from 'discord.js';

process.env.DB_PATH = ':memory:';
process.env.DISCORD_TOKEN = 'test';
process.env.CLIENT_ID = 'test';
const { db } = await import('../dist/db.js');
const { openfrontApi } = await import('../dist/api.js');
const { whoisCommand, handleWhoisInteraction, whoisClansPerPage } = await import('../dist/commands/whois.js');
after(() => db.close());

const clans = count => Array.from({ length: count }, (_, n) => ({ tag: `C${n}`, name: `Clan number ${n} ${'x'.repeat(80)}`, role: 'member' }));
const profile = count => ({ username: 'Player', clans: clans(count), stats: null, createdAt: '2026-01-01T00:00:00.000Z' });
let serial = 0;
function lookup(guildId, subject) {
  return { guildId, user: { id: `reader-${++serial}` },
    options: { getUser: name => name === 'user' ? { id: subject } : null, getString: () => null },
    deferReply: async () => {}, editReply: async function (value) { this.output = value; return { id: `message-${serial}` }; } };
}
function click(source, customId, overrides = {}) {
  return { isButton: () => true, customId, guildId: source.guildId, user: source.user, message: { id: `message-${source.serialId}` },
    replies: [], updates: [], followups: [],
    async reply(value) { this.replies.push(value); }, async update(value) { this.updates.push(value); },
    async followUp(value) { this.followups.push(value); }, ...overrides };
}
const clanField = output => output.embeds[0].data.fields.find(f => f.name.startsWith('Clans'));
const buttons = output => output.components[0].components.map(b => b.toJSON());

async function open(t, count, guildId = `whois-guild-${serial + 1}`) {
  const subject = `whois-subject-${serial + 1}`;
  db.linkGuildUser(guildId, 'manager', subject, `whois-account-${serial + 1}`, 'Stored');
  t.mock.method(openfrontApi, 'getPlayerProfile', async () => profile(count));
  const i = lookup(guildId, subject);
  i.serialId = serial;
  await whoisCommand.execute(i);
  return { i, subject, guildId };
}

test('a short clan list keeps the single Clans field without page controls', async t => {
  const { i } = await open(t, whoisClansPerPage);
  assert.equal(clanField(i.output).name, 'Clans');
  assert.equal(clanField(i.output).value.split('\n').length, whoisClansPerPage);
  assert.deepEqual(i.output.components, []);
});

test('many clans are paged within Discord field limits and invoker-only buttons move between pages', async t => {
  const total = whoisClansPerPage * 2 + 3;
  const { i } = await open(t, total);
  const first = clanField(i.output);
  assert.equal(first.name, `Clans (${total}) — page 1/3`);
  assert.ok(first.value.length <= 1024);
  assert.match(first.value, /\[C0\]/);
  const [previous, next] = buttons(i.output);
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, false);

  const intruder = click(i, next.custom_id, { user: { id: 'someone-else' } });
  assert.equal(await handleWhoisInteraction(intruder), true);
  assert.equal(intruder.replies[0].flags, MessageFlags.Ephemeral);
  assert.equal(intruder.updates.length, 0);

  const wrongMessage = click(i, next.custom_id, { message: { id: 'other-message' } });
  await handleWhoisInteraction(wrongMessage);
  assert.match(wrongMessage.replies[0].content, /different/);

  const second = click(i, next.custom_id);
  assert.equal(await handleWhoisInteraction(second), true);
  assert.match(clanField(second.updates[0]).name, /page 2\/3/);
  assert.match(clanField(second.updates[0]).value, new RegExp(`\\[C${whoisClansPerPage}\\]`));
  const third = click(i, next.custom_id);
  await handleWhoisInteraction(third);
  const last = clanField(third.updates[0]);
  assert.match(last.name, /page 3\/3/);
  assert.equal(last.value.split('\n').length, 3);
  assert.equal(buttons(third.updates[0])[1].disabled, true);
  // Other identity fields stay identical across pages.
  assert.deepEqual(third.updates[0].embeds[0].data.fields.filter(f => !f.name.startsWith('Clans')),
    i.output.embeds[0].data.fields.filter(f => !f.name.startsWith('Clans')));
  const back = click(i, previous.custom_id);
  await handleWhoisInteraction(back);
  assert.match(clanField(back.updates[0]).name, /page 2\/3/);
});

test('page controls stop when the looked-up identity link changes', async t => {
  const { i, subject, guildId } = await open(t, whoisClansPerPage + 1);
  db.unlinkGuildUser(guildId, 'manager', subject);
  const [, next] = buttons(i.output);
  const change = click(i, next.custom_id);
  assert.equal(await handleWhoisInteraction(change), true);
  assert.deepEqual(change.updates[0].components, []);
  assert.match(change.followups[0].content, /identity link changed/);
  const later = click(i, next.custom_id);
  await handleWhoisInteraction(later);
  assert.match(later.replies[0].content, /expired/);
});

test('unrelated and malformed custom IDs fall through', async () => {
  for (const customId of ['whois-stats:legacy', 'whois:id:sideways', 'whois:id:next:extra', 'stats:id:next']) {
    assert.equal(await handleWhoisInteraction({ isButton: () => true, customId }), false, customId);
  }
  assert.equal(await handleWhoisInteraction({ isButton: () => false, customId: 'whois:id:next' }), false);
});
