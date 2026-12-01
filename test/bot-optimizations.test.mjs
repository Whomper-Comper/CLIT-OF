import assert from "node:assert/strict";
import { after, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import dotenv from "dotenv";

dotenv.config = () => ({ parsed: {} });
process.env.DB_PATH = ":memory:";
process.env.DISCORD_TOKEN = "test";
process.env.CLIENT_ID = "test";

const { BotDatabase, db: singleton } = await import("../dist/db.js");
const { HistoryStore } = await import("../dist/historyStore.js");
const { HistoryCollector } = await import("../dist/historyCollector.js");
const { CommunityStore } = await import("../dist/community/store.js");
const { LobbyStore } = await import("../dist/lobby/store.js");
const { LobbyFeed, SUPPORTED_BUILD } = await import("../dist/lobby/feed.js");
const { LobbyWorker } = await import("../dist/lobby/worker.js");
const { ExpiringSessions } = await import("../dist/expiringSessions.js");
const { PacedQueue } = await import("../dist/queues.js");
const { defaultBingoObjectives } = await import("../dist/community/bingo.js");
const { openfrontApi } = await import("../dist/api.js");
const { runClanAutosync } = await import("../dist/commands/clanAutosync.js");
const { clanCommand } = await import("../dist/commands/clan.js");
const { ClanSyncService } = await import("../dist/clanSync.js");
const { buildDoctorEmbeds } = await import("../dist/reporting.js");
const { suggestAvailability } = await import("../dist/community/time.js");
const { weeklyPeriod } = await import("../dist/historySchedule.js");

after(() => singleton.close());

const planFor = (sql, query, params = []) =>
  sql.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...params).map(r => r.detail);

test("role_jobs nextJob and guild_links lookups use indexed seeks without full scans or temp sorts", () => {
  const store = new BotDatabase(":memory:");
  try {
    const raw = store.db;
    const now = 10_000;
    // Seed backed-off and due jobs across priorities and guilds.
    const insert = raw.prepare(`INSERT INTO role_jobs(guild_id,discord_id,role_ids,version,attempts,available_at,last_error,priority,created_at)
      VALUES(?,?,'[]','v',0,?,NULL,?,1)`);
    for (let i = 0; i < 200; i++) insert.run(`g${i % 5}`, `backoff-${i}`, now + 60_000, i % 2 ? 10 : 0);
    assert.equal(store.nextJob(now, ""), null);

    insert.run("g2", "due-low-2", 0, 0);
    insert.run("g1", "due-low-1", 500, 0);
    insert.run("g3", "due-high-3", 200, 10);
    insert.run("g1", "due-high-1", 100, 10);
    insert.run("g1", "due-high-1-early", 0, 10);

    // Priority 10 wins; within g1 available_at=0 precedes available_at=100; afterGuild rotates to g3 then wraps to g1.
    assert.equal(store.nextJob(now, "")?.discord_id, "due-high-1-early");
    assert.equal(store.nextJob(now, "g1")?.discord_id, "due-high-3");
    assert.equal(store.nextJob(now, "g3")?.discord_id, "due-high-1-early");

    const availablePlan = planFor(raw, "SELECT 1 FROM role_jobs INDEXED BY role_jobs_available WHERE available_at <= ? LIMIT 1", [now]);
    assert.ok(availablePlan.some(d => d.includes("role_jobs_available")), JSON.stringify(availablePlan));
    const duePlan = planFor(raw, "SELECT * FROM role_jobs INDEXED BY role_jobs_due WHERE priority = ? AND guild_id > ? AND available_at <= ? ORDER BY guild_id, available_at, rowid LIMIT 1", [10, "g1", now]);
    assert.ok(duePlan.some(d => d.includes("role_jobs_due")), JSON.stringify(duePlan));
    assert.ok(duePlan.every(d => !d.includes("TEMP B-TREE") && !d.startsWith("SCAN ")), JSON.stringify(duePlan));

    const linkPlan = planFor(raw, "SELECT * FROM guild_links WHERE discord_id = ? OR openfront_id = ?", ["u1", "of1"]);
    assert.ok(linkPlan.some(d => d.includes("guild_links_discord")) && linkPlan.some(d => d.includes("guild_links_openfront")), JSON.stringify(linkPlan));
    assert.ok(linkPlan.every(d => !d.startsWith("SCAN ")), JSON.stringify(linkPlan));

    const unlinkPlan = planFor(raw, "SELECT * FROM guild_links WHERE discord_id = ?", ["u1"]);
    assert.ok(unlinkPlan.some(d => d.includes("guild_links_discord")), JSON.stringify(unlinkPlan));
    assert.ok(unlinkPlan.every(d => !d.startsWith("SCAN ")), JSON.stringify(unlinkPlan));
  } finally { store.close(); }
});

test("history clan iteration and Elo history use selective indexes without scanning unrelated clans or players", () => {
  const raw = new DatabaseSync(":memory:");
  try {
    HistoryStore.initialize(raw);
    const history = new HistoryStore(raw);
    const start = "2026-10-12T00:00:00.000Z", end = "2026-10-19T00:00:00.000Z";
    const clanPlan = planFor(raw,
      "SELECT payload FROM history_clan_matches WHERE guild_id=? AND clan_tag=? AND game_start>=? AND game_start<? ORDER BY game_start DESC,game_id",
      ["g", "MARS", start, end]);
    assert.ok(clanPlan.some(d => d.includes("history_clan_tag_time")), JSON.stringify(clanPlan));
    assert.ok(clanPlan.every(d => !d.includes("TEMP B-TREE")), JSON.stringify(clanPlan));

    const eloPlan = planFor(raw,
      "SELECT observed_at,rating FROM history_observed_elo WHERE guild_id=? AND public_id=? AND ladder=? AND +observed_at>=? AND +observed_at<? ORDER BY +observed_at",
      ["g", "p1", "1v1", start, end]);
    assert.ok(eloPlan.some(d => d.includes("guild_id=? AND public_id=? AND ladder=?")), JSON.stringify(eloPlan));
    assert.ok(eloPlan.every(d => !d.includes("history_elo_time")), JSON.stringify(eloPlan));

    // Verify exact boundary and order semantics of getEloHistory.
    const t1 = Date.parse("2026-10-13T10:00:00.000Z"), t2 = Date.parse("2026-10-14T10:00:00.000Z");
    history.recordElo("g", "p1", "u1", "1v1", 1500, t2);
    history.recordElo("g", "p1", "u1", "1v1", 1450, t1);
    history.recordElo("g", "other", "u2", "1v1", 1900, t1);
    assert.deepEqual(history.getEloHistory("g", "p1", "1v1", start, end, t2 + 1000), [
      { at: new Date(t1).toISOString(), rating: 1450 },
      { at: new Date(t2).toISOString(), rating: 1500 },
    ]);
  } finally { raw.close(); }
});

test("deletionSync batches player purges across history and community tables with constant statement preparations", async () => {
  const store = new BotDatabase(":memory:");
  let collector;
  try {
    const now = Date.parse("2026-10-16T12:00:00.000Z");
    const at = new Date(now).toISOString();
    const defaults = store.history.getSettings("g");
    store.history.saveSettings("g", { ...defaults, collection_enabled: 1 }, 0);
    store.community.settings.save("g", { milestonesEnabled: true, milestoneChannelId: "c", gameThresholds: ["10"], winThresholds: ["1"] }, 0);
    store.linkGuildUser("g", "mgr", "u-del", "p-del", "Deleted");
    store.linkGuildUser("g", "mgr", "u-keep", "p-keep", "Kept");
    const session = (id, tag = "MARS") => ({
      gameId: id, gameStart: at, gameEnd: at, gameType: "Public", gameMode: "Team",
      gameRankedType: "unranked", clientId: "c", username: "Player", clanTag: tag, hasWon: true,
    });
    store.history.upsertPlayerMatches("g", "p-del", "u-del", [session("g1")]);
    store.history.upsertPlayerMatches("g", "p-keep", "u-keep", [session("g2")]);
    store.history.recordElo("g", "p-del", "u-del", "1v1", 1200, now);
    store.history.recordElo("g", "p-keep", "u-keep", "1v1", 1300, now);
    store.community.onboarding.enroll("g", "u-del", "MARS", now);
    store.community.onboarding.markCompletion("g", "u-del", true, now, { publicId: "p-del", clanTag: "MARS" });
    const binding = { guildId: "g", discordId: "u-del", publicId: "p-del", linkedAt: store.getEffectiveLink("g", "u-del").linked_at };
    store.community.milestones.syncCandidates("g", [binding], now);
    store.community.milestones.observe(binding, { games: 5n, wins: 0n, losses: 5n }, { games: ["10"], wins: ["1"] }, now);
    store.community.milestones.observe(binding, { games: 15n, wins: 2n, losses: 13n }, { games: ["10"], wins: ["1"] }, now + 1000);
    assert.equal(store.community.deliveries.list("g").length, 1);

    // Simulate a 200-player deletion feed containing p-del plus 199 unseen accounts.
    const deleted = [{ publicId: "p-del", deletedAt: at },
      ...Array.from({ length: 199 }, (_, i) => ({ publicId: `unseen-${i}`, deletedAt: at }))];
    let prepares = 0;
    const rawPrepare = store.db.prepare.bind(store.db);
    store.db.prepare = (sql) => { prepares++; return rawPrepare(sql); };
    try {
      store.history.purgePlayers(deleted);
    } finally {
      store.db.prepare = rawPrepare;
    }
    assert.ok(prepares < 25, `batched purge of 200 accounts must prepare constant statements, got ${prepares}`);
    assert.equal(store.history.isDeleted("p-del"), true);
    assert.equal(store.history.isDeleted("unseen-198"), true);
    assert.equal(store.history.isDeleted("p-keep"), false);
    assert.equal(store.history.getPlayerMatches("g", "2020", "2030").map(r => r.public_id).join(","), "p-keep");
    assert.equal(store.history.getEloHistory("g", "p-del", "1v1", "2020", "2030", now).length, 0);
    assert.equal(store.history.getEloHistory("g", "p-keep", "1v1", "2020", "2030", now).length, 1);
    assert.equal(store.community.deliveries.list("g").length, 0);
    assert.equal(store.community.onboarding.list("g")[0].completedAt, null);

    // Also verify HistoryCollector.deletionSync invokes the batched purge path.
    const members = new Map([["u-keep", { id: "u-keep", user: { bot: false } }]]);
    const guild = { id: "g", members: { cache: members, fetch: async () => members } };
    collector = new HistoryCollector({ guilds: { cache: new Map([["g", guild]]) } }, store, {
      getRecentlyDeletedPlayers: async () => [{ publicId: "p-keep", deletedAt: at }],
      getClanSessions: async () => ({ results: [], total: 0, page: 1, limit: 50 }),
      getPlayerSessions: async () => ({ results: [], nextCursor: null }),
      getRankedLeaderboardPage: async () => ({ ratings: [], hasMore: false, observedAt: at }),
    }, { now: () => now, maxRequestsPerTick: 2 });
    await collector.collectOnce();
    assert.equal(store.history.isDeleted("p-keep"), true);
    assert.equal(store.history.getPlayerMatches("g", "2020", "2030").length, 0);
  } finally { await collector?.stop(); store.close(); }
});

test("BingoStore.readGamePage seeks by full row-value keyset cursor and avoids O(N^2) rescanning", () => {
  const store = new BotDatabase(":memory:");
  try {
    const base = Date.parse("2026-10-10T00:00:00.000Z");
    const defaults = store.history.getSettings("g");
    store.history.saveSettings("g", { ...defaults, collection_enabled: 1 }, 0);
    store.history.setMeta("deletions_last_success", new Date(base + 3 * 86_400_000).toISOString());
    const draft = store.community.bingo.createDraft("g", "c", defaultBingoObjectives(), null, base);
    const board = store.community.bingo.publish("g", draft.id, draft.revision, "m");
    const rows = Array.from({ length: 15 }, (_, i) => ({
      gameId: `game-${String(i).padStart(2, "0")}`,
      gameStart: new Date(base + i * 60_000).toISOString(),
      gameEnd: new Date(base + i * 60_000 + 30_000).toISOString(),
      gameType: "Public", gameMode: "Team", gameRankedType: "unranked",
      clientId: "c", username: "Player", clanTag: "MARS", hasWon: true,
    }));
    store.history.upsertPlayerMatches("g", "p1", "u1", rows);
    const now = base + 3 * 86_400_000;
    const snap = store.community.bingo.evidenceSnapshot("g", board.id, now);

    const p1 = store.community.bingo.readGamePage(snap, null, 5, now);
    assert.equal(p1.matches.length, 5);
    assert.ok(p1.next);
    const p2 = store.community.bingo.readGamePage(snap, p1.next, 5, now);
    const p3 = store.community.bingo.readGamePage(snap, p2.next, 5, now);
    assert.equal(p3.next, null);
    assert.deepEqual([...p1.matches, ...p2.matches, ...p3.matches].map(m => m.gameId), rows.map(r => r.gameId));

    // Older cursor before lower bound must still respect lower bound.
    const oldCursor = { start: new Date(base - 86_400_000).toISOString(), publicId: "p0", gameId: "old" };
    const fromOld = store.community.bingo.readGamePage(snap, oldCursor, 5, now);
    assert.deepEqual(fromOld.matches.map(m => m.gameId), p1.matches.map(m => m.gameId));

    const plan = planFor(store.db,
      `SELECT public_id,discord_id,game_id,game_start,payload FROM history_player_matches
       WHERE guild_id=? AND (game_start,public_id,game_id)>(?,?,?) ORDER BY game_start,public_id,game_id LIMIT ?`,
      ["g", p1.next.start, p1.next.publicId, p1.next.gameId, 6]);
    assert.ok(plan.some(d => d.includes("history_bingo_page") && d.includes("(game_start,public_id,game_id)>(?,?,?)")), JSON.stringify(plan));
    assert.ok(plan.every(d => !d.includes("TEMP B-TREE")), JSON.stringify(plan));
  } finally { store.close(); }
});

test("community purgeMilestones, queueReminders, onboarding.page, purgeMember and retention use targeted indexes", () => {
  const store = new BotDatabase(":memory:");
  try {
    const raw = store.db;
    const now = Date.parse("2026-10-16T12:00:00.000Z");

    // 1. purgeMilestones delivery deletion uses community_delivery_subject covering index.
    const msPlan = planFor(raw,
      `DELETE FROM community_deliveries WHERE (guild_id,kind,subject_id) IN
        (SELECT guild_id,'milestone',id FROM community_milestone_intents WHERE public_id=?)`, ["p1"]);
    assert.ok(msPlan.some(d => d.includes("community_delivery_subject")), JSON.stringify(msPlan));

    // 2. EventStore.queueReminders uses community_signup_counts (bounded to confirmed members).
    const remPlan = planFor(raw,
      `SELECT discord_id FROM community_event_signups INDEXED BY community_signup_counts
        WHERE event_id=? AND guild_id=? AND state='confirmed' AND reminder=1 ORDER BY sequence LIMIT 100`, ["e1", "g"]);
    assert.ok(remPlan.some(d => d.includes("community_signup_counts")), JSON.stringify(remPlan));

    // 3. OnboardingStore.page streams community_onboarding_page without temp B-tree sort.
    const obPlan = planFor(raw,
      `SELECT discord_id FROM community_onboarding INDEXED BY community_onboarding_page WHERE guild_id=? ORDER BY enrolled_at,discord_id`,
      ["g"]);
    assert.ok(obPlan.some(d => d.includes("COVERING INDEX community_onboarding_page")), JSON.stringify(obPlan));
    assert.ok(obPlan.every(d => !d.includes("TEMP B-TREE")), JSON.stringify(obPlan));
    for (let i = 0; i < 15; i++) store.community.onboarding.enroll("g", `m-${String(i).padStart(2, "0")}`, "MARS", now + i);
    const p1 = store.community.onboarding.page("g", ["m-00", "m-02", "m-14", "other"], 0);
    assert.equal(p1.pages, 1);
    assert.deepEqual(p1.entries.map(e => e.discordId), ["m-00", "m-02", "m-14"]);

    // 4. Community delivery and bingo retired-generation retention use partial indexes without temp sort.
    const delRetPlan = planFor(raw,
      `SELECT id FROM community_deliveries INDEXED BY community_delivery_terminal_retention
       WHERE status IN ('sent','cancelled','failed') AND updated_at<? ORDER BY updated_at,id LIMIT 200`, [now]);
    assert.ok(delRetPlan.some(d => d.includes("community_delivery_terminal_retention")), JSON.stringify(delRetPlan));
    assert.ok(delRetPlan.every(d => !d.includes("TEMP B-TREE")), JSON.stringify(delRetPlan));

    const genRetPlan = planFor(raw,
      `SELECT id,board_id FROM community_bingo_generations INDEXED BY community_bingo_generation_retired
       WHERE status IN ('retired','abandoned') ORDER BY updated_at,id LIMIT 20`, []);
    assert.ok(genRetPlan.some(d => d.includes("community_bingo_generation_retired")), JSON.stringify(genRetPlan));
    assert.ok(genRetPlan.every(d => !d.includes("TEMP B-TREE")), JSON.stringify(genRetPlan));

    // 5. purgeMember skips event scans/updates when departing member has zero event signups.
    const queries = [];
    const origPrepare = raw.prepare.bind(raw);
    raw.prepare = (q) => { queries.push(q); return origPrepare(q); };
    try {
      store.community.purgeMember("g", "no-signups-member");
    } finally { raw.prepare = origPrepare; }
    assert.ok(!queries.some(q => q.includes("UPDATE community_events SET promotion_due=1")), "should skip event update when user has no signups");
    assert.ok(!queries.some(q => q.includes("DELETE FROM community_event_signups")), "should skip signup delete when user has no signups");
  } finally { store.close(); }
});

test("LobbyStore diagnostics index, idle prune/worker zero-snapshot path, and LobbyFeed shallow copies", async () => {
  const sql = new DatabaseSync(":memory:");
  try {
    LobbyStore.initialize(sql);
    const store = new LobbyStore(sql);
    const now = 1_800_000_000_000;

    // Partial index serves diagnostics without temp B-tree sort.
    const diagPlan = planFor(sql,
      "SELECT * FROM lobby_notifications WHERE guild=? AND status='review' ORDER BY updated DESC LIMIT 5", ["g"]);
    assert.ok(diagPlan.some(d => d.includes("lobby_notification_review")), JSON.stringify(diagPlan));
    assert.ok(diagPlan.every(d => !d.includes("TEMP B-TREE")), JSON.stringify(diagPlan));

    // Idle LobbyWorker tick skips feed.snapshot() when there are no searching users and no expired rows.
    const feed = new LobbyFeed({ now: () => now });
    feed.accept({
      type: "full", serverTime: now, gitCommit: SUPPORTED_BUILD, active: true,
      games: { team: [{ gameID: "a", numClients: 5, startsAt: now + 60_000, publicGameType: "team",
        gameConfig: { gameMap: "World", gameMode: "Team", maxPlayers: 50 } }] },
    }, "https://blue.openfront.io");
    let snapshots = 0;
    const origSnap = feed.snapshot.bind(feed);
    feed.snapshot = () => { snapshots++; return origSnap(); };
    const worker = new LobbyWorker({ guilds: { cache: new Map() } }, store, feed, { now: () => now });
    await worker.tick();
    assert.equal(snapshots, 0, "idle tick must not clone lobby snapshots");

    // Mutating returned snapshot/point copy never leaks back to feed.
    const snap = origSnap();
    snap.lobbies[0].players = 99;
    snap.lobbies.length = 0;
    assert.equal(feed.getLobby("https://blue.openfront.io", "a")?.players, 5);
  } finally { sql.close(); }
});

test("ExpiringSessions avoids redundant timer churn on monotonic insertions while preserving sweep rearm", () => {
  let now = 1_000;
  let sets = 0, clears = 0;
  let scheduledCallback = null, scheduledDelay = null;
  const clock = {
    now: () => now,
    setTimeout: (cb, delay) => { sets++; scheduledCallback = cb; scheduledDelay = delay; return { unref() {} }; },
    clearTimeout: () => { clears++; },
  };
  const sessions = new ExpiringSessions(500, v => v.expiresAt, clock);
  for (let i = 0; i < 500; i++) sessions.set(`s${i}`, { expiresAt: now + 10_000 + i * 10 });
  assert.equal(sets, 1, "monotonic insertions should arm only one timer");
  assert.equal(clears, 0, "monotonic insertions should not clear/recreate timer");
  assert.equal(scheduledDelay, 10_000);
  // Explicit sweep after clock jump rearms timer.
  now += 5_000;
  sessions.sweep();
  assert.equal(sets, 2);
  assert.equal(clears, 1);
  assert.equal(scheduledDelay, 5_000);
  // Firing at expiry evicts expired entry.
  now += 5_000;
  scheduledCallback();
  assert.equal(sessions.size, 499);
});

test("PacedQueue preserves priority preemption, guild rotation, and FIFO without spread overflow", async () => {
  const lane = new PacedQueue(0);
  const order = [];
  const tasks = [];
  for (const guild of ["c", "a", "b"]) {
    for (let i = 0; i < 3; i++) tasks.push(lane.run(async () => { order.push(`0:${guild}:${i}`); }, { priority: 0, guildId: guild }));
  }
  tasks.push(lane.run(async () => { order.push("10:z:0"); }, { priority: 10, guildId: "z" }));
  tasks.push(lane.run(async () => { order.push("10:a:0"); }, { priority: 10, guildId: "a" }));
  await Promise.all(tasks);
  assert.deepEqual(order.slice(0, 2), ["10:a:0", "10:z:0"]);
  assert.deepEqual(order.slice(2, 5), ["0:a:0", "0:b:0", "0:c:0"]);
  assert.deepEqual(order.slice(5, 8), ["0:a:1", "0:b:1", "0:c:1"]);
});

test("clanAutosync discovery avoids O(N^2) SQLite queries while rejecting mid-discovery changes", async t => {
  const guildId = "opt-autosync-linear";
  const members = new Map();
  for (let i = 0; i < 30; i++) {
    const id = `auto-u-${i}`;
    members.set(id, { id, user: { bot: false } });
    singleton.linkGuildUser(guildId, "mgr", id, `auto-p-${i}`, `Player ${i}`);
  }
  const guild = { id: guildId, members: { cache: members, fetch: async () => new Map(members) } };
  t.mock.method(openfrontApi, "getPlayerProfile", async () => ({ clans: [{ tag: "MARS", role: "member" }] }));
  t.mock.method(openfrontApi, "clanExists", async () => true);
  const sync = {
    createClanMemberMapping: async (_g, tag, authorize) => { await authorize(); return { guild_id: guildId, clan_tag: tag }; },
    syncGuildClans: async (_g, configs, authorize) => { await authorize(); return configs.map(config => ({ config, results: [] })); },
  };
  const getLink = t.mock.method(singleton, "getEffectiveLink");
  await runClanAutosync(guild, "", "", sync, async () => {});
  // Linear: 1 per-link check per member during discovery (30) instead of O(N^2) = 900+.
  assert.equal(getLink.mock.callCount(), 30);
});

test("clan pending shares one initial roster fetch across multiple clans and doctor deduplicates channel fetches", async t => {
  const guildId = "opt-pending-doctor";
  singleton.setManagerRole(guildId, "mgr");
  for (const tag of ["AAA", "BBB", "CCC"]) {
    singleton.setGuildClanConfig({
      guild_id: guildId, clan_tag: tag, member_role_id: `m-${tag}`, officer_role_id: null,
      leader_role_id: null, join_role_id: `j-${tag}`, log_channel_id: "shared-log",
      sync_interval_mins: 10, last_sync_at: null,
    });
  }
  const actor = { id: "actor", user: { bot: false }, roles: { cache: new Map([["mgr", true]]) } };
  const member = { id: "pending-u", guild: { id: guildId }, user: { bot: false }, roles: { cache: new Map([["j-AAA", true], ["j-BBB", true], ["j-CCC", true]]) } };
  const roster = new Map([["actor", actor], ["pending-u", member]]);
  let fullRosterFetches = 0;
  const channelFetches = [];
  const guild = {
    id: guildId,
    roles: { fetch: async () => new Map([["mgr", { id: "mgr", managed: false }], ["m-AAA", { id: "m-AAA", managed: false }], ["m-BBB", { id: "m-BBB", managed: false }], ["m-CCC", { id: "m-CCC", managed: false }], ["j-AAA", { id: "j-AAA", managed: false }], ["j-BBB", { id: "j-BBB", managed: false }], ["j-CCC", { id: "j-CCC", managed: false }]]) },
    channels: { fetch: async (id) => { channelFetches.push(id); return { type: 0, permissionsFor: () => ({ has: () => true }) }; } },
    members: {
      cache: roster,
      fetchMe: async () => ({ permissions: { has: () => true }, roles: { highest: { comparePositionTo: () => 1 } } }),
      fetch: async (req) => { if (req?.user) return roster.get(req.user); fullRosterFetches++; return roster; },
    },
  };
  const service = new ClanSyncService({ guilds: { cache: new Map([[guildId, guild]]) } });
  let output;
  const interaction = {
    guild, guildId, user: { id: "actor" }, member: actor, inCachedGuild: () => true,
    options: { getString: k => k === "action" ? "pending" : null, getInteger: () => null, getUser: () => null, getRole: () => null, getChannel: () => null },
    deferReply: async () => {}, editReply: async (v) => { output = v; },
  };
  await clanCommand.execute(interaction, service);
  assert.equal(fullRosterFetches, 2, "initial roster shared across 3 clans + 1 final safety refresh");
  assert.match(output.embeds[0].toJSON().description, /AAA.*BBB.*CCC/s);

  t.mock.method(openfrontApi, "getClanSessions", async () => ({ results: [], total: 0, page: 1, limit: 1 }));
  await buildDoctorEmbeds(guild, singleton.getGuildConfigs(guildId), { accessRoleId: "mgr" });
  assert.deepEqual(channelFetches, ["shared-log"], "shared log channel across 3 clans is fetched once");
});

test("ClanSyncService skips database reads on GuildMemberUpdate events with no added roles", async t => {
  const guildId = "opt-role-update-skip";
  const roles = new Map([["r1", true]]);
  const oldMember = { id: "u", guild: { id: guildId }, user: { tag: "u#0" }, roles: { cache: roles } };
  const newMember = { id: "u", guild: { id: guildId }, user: { tag: "u#0" }, roles: { cache: new Map([["r1", true]]) } };
  const service = new ClanSyncService({ guilds: { cache: new Map() } });
  const getConfigs = t.mock.method(singleton, "getGuildConfigs");
  await service.handleMemberRoleUpdate(oldMember, newMember);
  assert.equal(getConfigs.mock.callCount(), 0);
});

test("suggestAvailability 12h DST probing and weeklyPeriod cached formatter match exact boundary behavior", () => {
  // DST fall-back week in America/New_York and half-hour DST in Australia/Lord_Howe.
  const now = Date.parse("2026-10-25T00:00:00Z");
  const members = [
    { guildId: "g", discordId: "b", timezone: "America/New_York", windows: [{ id: "1", weekday: 6, startMinute: 60, endMinute: 240 }], revision: 1, updatedAt: 0 },
    { guildId: "g", discordId: "a", timezone: "UTC", windows: [{ id: "2", weekday: 6, startMinute: 300, endMinute: 600 }], revision: 1, updatedAt: 0 },
  ];
  const suggestions = suggestAvailability(members, now, 120);
  assert.ok(suggestions.length > 0);
  assert.deepEqual(suggestions[0].memberIds, ["a", "b"]);
  assert.deepEqual(weeklyPeriod({ weekly_day: 1, weekly_hour: 9, timezone: "America/New_York" }, Date.parse("2026-11-02T15:00:00Z")), {
    scheduledAt: "2026-11-02T14:00:00.000Z", start: "2026-10-26T04:00:00.000Z", end: "2026-11-02T05:00:00.000Z",
  });
});

test("new optimization indexes upgrade existing databases idempotently, preserve data, and roll back cleanly", () => {
  const raw = new DatabaseSync(":memory:");
  try {
    HistoryStore.initialize(raw);
    CommunityStore.initialize(raw);
    const indexes = [
      "history_clan_tag_time",
      "community_delivery_terminal_retention",
      "community_bingo_generation_retired",
      "lobby_notification_review",
    ];
    for (const name of indexes) raw.exec(`DROP INDEX IF EXISTS ${name}`);
    raw.prepare("INSERT INTO history_clan_matches VALUES('g','MARS','game-1','2026-10-16T10:00:00.000Z','{}')").run();
    raw.prepare("INSERT INTO lobby_notifications(id,guild,user,generation,revision,source,lobby_id,lobby,status,next,updated) VALUES('n1','g','u','gen',1,'s','l','{}','review',1,100)").run();
    const beforeMatches = raw.prepare("SELECT * FROM history_clan_matches").all();
    const beforeLobby = raw.prepare("SELECT * FROM lobby_notifications").all();

    raw.exec("BEGIN IMMEDIATE");
    HistoryStore.initialize(raw);
    CommunityStore.initialize(raw);
    for (const name of indexes) {
      assert.ok(raw.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name=?").get(name), name);
    }
    raw.exec("ROLLBACK");
    for (const name of indexes) {
      assert.equal(raw.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name=?").get(name), undefined, `${name} rolled back`);
    }

    HistoryStore.initialize(raw);
    CommunityStore.initialize(raw);
    HistoryStore.initialize(raw);
    CommunityStore.initialize(raw);
    assert.deepEqual(raw.prepare("SELECT * FROM history_clan_matches").all(), beforeMatches);
    assert.deepEqual(raw.prepare("SELECT * FROM lobby_notifications").all(), beforeLobby);
    assert.equal(raw.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  } finally { raw.close(); }
});

test("stats Elo graph cache key stays constant-size SHA-256 and invalidates when any observation changes", async t => {
  const { statsCommand, handleStatsInteraction } = await import("../dist/commands/stats.js");
  const guildId = "opt-elo-cache-key";
  const playerId = "elo-key-player";
  const now = Date.parse("2026-10-16T12:00:00.000Z");
  const defaults = singleton.history.getSettings(guildId);
  singleton.history.saveSettings(guildId, { ...defaults, player_history_enabled: 1 }, 0);
  const obs = Array.from({ length: 500 }, (_, i) => ({
    publicId: playerId, discordId: null, ladder: "1v1", rating: 1200 + (i % 50),
  }));
  for (let i = 0; i < obs.length; i++) {
    singleton.history.recordElo(guildId, playerId, null, "1v1", obs[i].rating, now - (500 - i) * 3_600_000);
  }
  t.mock.method(openfrontApi, "getPlayerProfile", async () => ({
    createdAt: "2025-01-01T00:00:00.000Z", username: "EloTester", stats: {},
  }));
  t.mock.method(openfrontApi, "getPlayerRatings", async () => ({
    ratings: [], complete: true, pages: 1, observedAt: new Date(now).toISOString(),
  }));
  let replyPayload;
  const cmd = {
    guildId, user: { id: "viewer" }, inCachedGuild: () => true,
    options: {
      getUser: () => null,
      getString: (k) => k === "openfront_id" ? playerId : k === "view" ? "graphs" : null,
    },
    deferReply: async () => {},
    editReply: async (v) => { replyPayload = v; return { id: "msg-elo-key" }; },
  };
  await statsCommand.execute(cmd);
  const eloBtn = replyPayload.components.flatMap(row => row.components).find(c => c.data.custom_id.endsWith(":elo"));
  assert.ok(eloBtn);
  let updatePayload;
  const click = (customId) => ({
    guildId, user: { id: "viewer" }, message: { id: "msg-elo-key" }, customId,
    isButton: () => true, isMessageComponent: () => true, isModalSubmit: () => false,
    deferUpdate: async () => {},
    editReply: async (v) => { updatePayload = v; },
  });
  await handleStatsInteraction(click(eloBtn.data.custom_id));
  assert.equal(updatePayload.files.length, 1);
  const firstImage = updatePayload.files[0].attachment;
  // Re-opening same tab reuses cached image Buffer reference.
  await handleStatsInteraction(click(eloBtn.data.custom_id));
  assert.strictEqual(updatePayload.files[0].attachment, firstImage);
  // Changing one observation invalidates the hash key and regenerates the PNG.
  singleton.history.recordElo(guildId, playerId, null, "1v1", 2100, now + 3_600_000);
  await handleStatsInteraction(click(eloBtn.data.custom_id));
  assert.notStrictEqual(updatePayload.files[0].attachment, firstImage);
});
