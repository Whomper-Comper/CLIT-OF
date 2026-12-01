import { createHash, randomUUID } from "node:crypto";
import {
  ChatInputCommandInteraction,
  EmbedBuilder, Interaction, MessageFlags, SlashCommandBuilder,
} from "discord.js";
import { db, LinkedUser } from "../db.js";
import { openfrontApi, OpenFrontApiError, OpenFrontPlayerGame } from "../api.js";
import { extractDiscordId } from "../utils.js";
import { type PlayerStatsType } from "../playerStats.js";
import { AnalyticsMode, AnalyticsPeriod, loadPlayerAnalytics, normalizeMapName } from "../playerAnalytics.js";
import { CommandError, identityBindingCurrent, label, playerId, profileLink, shortText, throttle } from "./support.js";
import { eloLineGraph } from "./statsLineGraph.js";
import { commandErrorMessage } from "./errorMessages.js";
import { ExpiringSessions } from "../expiringSessions.js";

import { tabPrefix, historyMatchLimit, modes, periods, usesHistoryStats, type StatsTabs, type HistoryPages, type Ladder } from "./statsTypes.js";
import { renderStatsPage } from "./statsViews.js";

const tabs = new ExpiringSessions<StatsTabs>(500, session => session.expiresAt);
const tabLifetime = 10 * 60_000, historyPageSize = 5, historyBatchLimit = 20;
const historyEnabled = (guildId: string | null) => !guildId || db.history.getSettings(guildId).player_history_enabled === 1;

export const statsCommand = {
  data: new SlashCommandBuilder().setName("stats").setDescription("Explore OpenFront statistics, maps, match history and Elo")
    .addUserOption((option) => option.setName("user").setDescription("Discord user to look up"))
    .addStringOption((option) => option.setName("openfront_id").setDescription("OpenFront public ID, profile URL, or Discord ID"))
    .addStringOption((option) => option.setName("view").setDescription("Show aligned graphs or exact numbers (default: graphs)")
      .addChoices({ name: "Graphs", value: "graphs" }, { name: "Raw numbers", value: "numbers" }))
    .addStringOption((option) => option.setName("scope").setDescription("Match types to include (default: public)")
      .addChoices({ name: "Public matches", value: "public" }, { name: "Private matches", value: "private" },
        { name: "Singleplayer matches", value: "singleplayer" }, { name: "All match types", value: "all" }))
    .addStringOption((option) => option.setName("mode").setDescription("Game mode (default: Free For All)")
      .addChoices({ name: "Free For All", value: "ffa" }, { name: "Teams", value: "team" },
        { name: "Humans Vs Nations", value: "hvn" }, { name: "Ranked", value: "ranked" }, { name: "All modes", value: "all" }))
    .addStringOption((option) => option.setName("period").setDescription("Match period in UTC; recent periods use recorded history")
      .addChoices({ name: "All time", value: "all" }, { name: "Last 24 hours", value: "24h" }, { name: "Last 7 days", value: "7d" },
        { name: "Last 30 days", value: "30d" }, { name: "Last 90 days", value: "90d" }, { name: "Last 365 days", value: "365d" }))
    .addStringOption((option) => option.setName("map").setDescription("Exact map name, such as World (case insensitive)").setMaxLength(100))
    .addStringOption((option) => option.setName("ladder").setDescription("Ranked Elo ladder (default: 1v1)")
      .addChoices({ name: "1v1", value: "1v1" }, { name: "2v2", value: "2v2" }, { name: "Ranked FFA", value: "ffa" })),

  async execute(interaction: ChatInputCommandInteraction) {
    const user = interaction.options.getUser("user"), input = interaction.options.getString("openfront_id")?.trim();
    const selectedScope = interaction.options.getString("scope"), selectedMode = interaction.options.getString("mode"), selectedPeriod = interaction.options.getString("period");
    const scope: PlayerStatsType = selectedScope === "private" || selectedScope === "singleplayer" || selectedScope === "all" ? selectedScope : "public";
    const mode: AnalyticsMode = modes.includes(selectedMode as AnalyticsMode) ? selectedMode as AnalyticsMode : "ffa";
    const period: AnalyticsPeriod = periods.includes(selectedPeriod as AnalyticsPeriod) ? selectedPeriod as AnalyticsPeriod : "all";
    const selectedLadder = interaction.options.getString("ladder"), ladder: Ladder = selectedLadder === "2v2" || selectedLadder === "ffa" ? selectedLadder : "1v1";
    const map = interaction.options.getString("map")?.trim() || undefined;
    if (Boolean(user) === Boolean(input)) throw new CommandError("Provide exactly one of `user` or `openfront_id`.");
    if (map && (map.length > 100 || /[\r\n\u0000-\u001f]/.test(map) || !normalizeMapName(map))) throw new CommandError("Provide a map name of up to 100 characters on one line.");
    if ((period !== "all" || map) && !historyEnabled(interaction.guildId)) throw new CommandError("Player game history is disabled in this server's configuration. Enable it to use periods or maps.");
    throttle(`stats:${interaction.user.id}`, 3000);
    await interaction.deferReply();
    const discordId = user?.id ?? (input ? extractDiscordId(input) : null);
    let link: LinkedUser | null, id: string;
    if (discordId) {
      link = interaction.guildId ? db.getEffectiveLink(interaction.guildId, discordId) : db.getUserByDiscordId(discordId);
      if (!link) throw new CommandError(`Discord user <@${discordId}> has no link available here.`);
      id = link.openfront_id;
    } else {
      id = playerId(input!);
      link = interaction.guildId ? db.getEffectiveLinkByOpenFrontId(interaction.guildId, id) : db.getUserByOpenFrontId(id);
    }
    let profile;
    try { profile = await openfrontApi.getPlayerProfile(id); }
    catch (error) { if (!link) throw error; }
    if (!identityBindingCurrent(interaction.guildId, link)) throw new CommandError("The identity link changed while loading. Run `/stats` again.");
    if (!profile && !link) throw new CommandError("That OpenFront profile was not found, and no link is available here.");
    const name = profile?.username || link?.openfront_username || id;
    const base = new EmbedBuilder().setTitle(shortText(`Stats: ${label(name)}`, 256)).setColor(profile ? 0x3b82f6 : 0xf59e0b)
      .addFields({ name: "OpenFront Profile", value: profileLink(id, name) });
    if (!profile) base.setDescription("The stored link is available, but live profile statistics could not be loaded.");
    const now = Date.now();
    const session: StatsTabs = { id: randomUUID(), userId: interaction.user.id, guildId: interaction.guildId, messageId: null,
      playerId: id, discordId: link?.discord_id ?? null, identityVersion: link?.linked_at ?? null, expiresAt: now + tabLifetime, now, busy: false, base, stats: profile?.stats, mode, scope, period, map, ladder,
      view: interaction.options.getString("view") === "numbers" ? "numbers" : "graphs", page: "stats", history: new Map(), analytics: new Map(),
      eloGraphs: new Map(), historyRevision: db.history.getSettings(interaction.guildId ?? "dm").revision };
    tabs.set(session.id, session);
    try {
      let error: string | undefined;
      if (usesHistoryStats(session)) {
        try { await ensureAnalytics(session); }
        catch (cause) { error = commandErrorMessage(cause, session.guildId); }
        if (!sessionLive(session)) throw new CommandError("These statistics expired while loading. Run `/stats` again.");
        if (!historyEnabled(session.guildId)) throw new CommandError("Player game history was disabled while these statistics loaded.");
      }
      if (!identityBindingCurrent(interaction.guildId, link)) throw new CommandError("The identity link changed while loading. Run `/stats` again.");
      const message = await interaction.editReply(render(session, error));
      session.messageId = message?.id ?? null;
    } catch (error) { tabs.delete(session.id); throw error; }
  },
};

export async function handleStatsInteraction(interaction: Interaction): Promise<boolean> {
  if (interaction.isButton() && interaction.customId.startsWith("whois-stats:")) {
    await interaction.reply({ content: "Statistics moved to `/stats`. Run it again to open fresh pages.", flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!interaction.isButton() || !interaction.customId.startsWith(tabPrefix)) return false;
  const [, id, action, extra] = interaction.customId.split(":");
  if (extra !== undefined || ![...modes, "stats", "buildings", "history", "elo", "graphs", "numbers", "previous", "next", "elo-1v1", "elo-2v2", "elo-ffa"].includes(action)) return false;
  const session = tabs.get(id);
  const reject = async (content: string) => { await interaction.reply({ content, flags: MessageFlags.Ephemeral }); return true; };
  if (!session || session.expiresAt <= Date.now()) {
    if (session) tabs.delete(id);
    return reject("These statistics expired. Run `/stats` again to refresh them.");
  }
  if (interaction.user.id !== session.userId) return reject("Only the person who ran `/stats` can change these pages.");
  if (interaction.guildId !== session.guildId || !session.messageId || interaction.message.id !== session.messageId) return reject("These controls belong to a different statistics message. Run `/stats` again.");
  if (session.busy) return reject("A statistics page is still loading. Please try again in a moment.");
  if ((action === "next" || action === "previous") && session.page !== "history") return reject("Open Game history before changing its page.");
  const targetPage = action === "stats" || action === "buildings" || action === "history" || action === "elo" ? action
    : action.startsWith("elo-") ? "elo" : session.page;
  const needsHistory = targetPage === "history" || targetPage === "elo" || (targetPage === "stats" && usesHistoryStats(session));
  if (needsHistory && !historyEnabled(session.guildId)) return reject("Player game history is disabled in this server's configuration.");
  session.busy = true;
  try {
    await interaction.deferUpdate();
    if (!sessionLive(session)) { await interaction.followUp({ content: "These statistics expired. Run `/stats` again.", flags: MessageFlags.Ephemeral }); return true; }
    const invalidateIdentity = async () => {
      tabs.delete(id);
      const message = "The identity link changed. Run `/stats` again.";
      await interaction.editReply({ embeds: [new EmbedBuilder().setTitle("Statistics unavailable").addFields({ name: "Identity changed", value: message })],
        components: [], files: [], attachments: [], allowedMentions: { parse: [] } });
      await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
    };
    if (!sessionIdentityCurrent(session)) { await invalidateIdentity(); return true; }
    if (modes.includes(action as AnalyticsMode)) session.mode = action as AnalyticsMode;
    else if (action === "stats" || action === "buildings" || action === "history" || action === "elo") session.page = action;
    else if (action === "graphs" || action === "numbers") session.view = action;
    else if (action.startsWith("elo-")) { session.ladder = action.slice(4) as Ladder; session.page = "elo"; if (session.elo?.ladder !== session.ladder) session.elo = undefined; }
    let error: string | undefined;
    try {
      if (needsHistory) assertHistoryCurrent(session);
      if (usesHistoryStats(session) && (session.page === "stats" || session.page === "history")) await ensureAnalytics(session);
      if (session.page === "history") await loadHistory(session, action === "next");
      if (session.page === "elo") await loadElo(session, action !== "graphs" && action !== "numbers");
    } catch (cause) { error = commandErrorMessage(cause, session.guildId); }
    if (needsHistory) {
      try { assertHistoryCurrent(session); }
      catch (cause) { error = commandErrorMessage(cause, session.guildId); }
    }
    if (!sessionLive(session) || (needsHistory && !historyEnabled(session.guildId))) {
      await interaction.followUp({ content: sessionLive(session) ? "Player game history was disabled while this page loaded."
        : "These statistics expired while loading. Run `/stats` again.", flags: MessageFlags.Ephemeral });
      return true;
    }
    if (!sessionIdentityCurrent(session)) { await invalidateIdentity(); return true; }
    const state = session.history.get(session.mode);
    if (session.page === "history" && state) {
      if (action === "previous") state.index = Math.max(0, state.index - 1);
      if (action === "next" && !error) state.index = Math.min(state.index + 1, state.pages.length - 1);
    }
    await interaction.editReply(render(session, error));
  } finally { session.busy = false; }
  return true;
}

function sessionLive(session: StatsTabs) { return tabs.get(session.id) === session && session.expiresAt > Date.now(); }
function sessionIdentityCurrent(session: StatsTabs) {
  return identityBindingCurrent(session.guildId, session.discordId && session.identityVersion
    ? { discord_id: session.discordId, openfront_id: session.playerId, linked_at: session.identityVersion } : null);
}

function assertHistoryCurrent(session: StatsTabs) {
  let reason = session.historyInvalid;
  if (!reason && db.history.isDeleted(session.playerId)) reason = "This player's stored history was deleted. Run `/stats` again to refresh the profile.";
  if (!reason && db.history.getSettings(session.guildId ?? "dm").revision !== session.historyRevision)
    reason = "History settings changed. Run `/stats` again to refresh these pages.";
  if (!reason && session.discordId) {
    const link = session.guildId ? db.getEffectiveLink(session.guildId, session.discordId) : db.getUserByDiscordId(session.discordId);
    if (!link || link.openfront_id !== session.playerId || link.linked_at !== session.identityVersion)
      reason = "The identity link changed. Run `/stats` again to refresh these pages.";
  }
  if (!reason) return;
  session.historyInvalid = reason;
  session.history.clear(); session.analytics.clear(); session.eloGraphs.clear();
  session.elo = undefined; session.eloLookup = undefined; session.eloRefreshMessage = undefined;
  throw new CommandError(reason);
}

async function ensureAnalytics(session: StatsTabs) {
  assertHistoryCurrent(session);
  if (session.analytics.has(session.mode)) return;
  const result = await loadPlayerAnalytics(openfrontApi, session.playerId, { mode: session.mode, scope: session.scope,
    period: session.period, map: session.map, now: session.now });
  if (!result) throw new CommandError("OpenFront could not find this player's game history. Run `/stats` again to check the profile.");
  assertHistoryCurrent(session);
  if (sessionLive(session) && historyEnabled(session.guildId)) session.analytics.set(session.mode, result);
}

async function loadHistory(session: StatsTabs, advance: boolean) {
  assertHistoryCurrent(session);
  const existing = session.history.get(session.mode);
  if (usesHistoryStats(session)) {
    if (existing) return;
    await ensureAnalytics(session);
    const analytics = session.analytics.get(session.mode);
    if (analytics) session.history.set(session.mode, historyState(analytics.games));
    return;
  }
  if (existing && (!advance || existing.index + 1 < existing.pages.length || !existing.nextCursor || existing.count >= historyMatchLimit)) return;
  const cursor = existing?.nextCursor ?? undefined;
  const response = await openfrontApi.getPlayerGames(session.playerId, { ...(session.mode === "all" ? {} : { filter: session.mode }),
    ...(session.scope === "all" ? {} : { type: session.scope }), ...(cursor ? { cursor } : {}) });
  if (!sessionLive(session) || !historyEnabled(session.guildId)) return;
  assertHistoryCurrent(session);
  if (response === null) throw new CommandError("OpenFront could not find this player's game history. The account may have been deleted or the public ID may no longer be available. Run `/stats` again to check the profile.");
  const state = existing ?? historyState([]);
  if (cursor) state.cursors.add(cursor);
  state.batches++;
  const results: OpenFrontPlayerGame[] = [];
  for (const game of response.results) {
    if (state.gameIds.has(game.gameId) || state.count + results.length >= historyMatchLimit) continue;
    state.gameIds.add(game.gameId); results.push(game);
  }
  if (state.count === 0 && state.pages.length === 1 && !state.pages[0].length) state.pages = [];
  for (let offset = 0; offset < results.length; offset += historyPageSize) state.pages.push(results.slice(offset, offset + historyPageSize));
  if (!state.pages.length) state.pages.push([]);
  state.count += results.length;
  const next = response.nextCursor;
  state.nextCursor = next && next !== cursor && !state.cursors.has(next) && state.count < historyMatchLimit && state.batches < historyBatchLimit ? next : null;
  session.history.set(session.mode, state);
}

function historyState(games: OpenFrontPlayerGame[]): HistoryPages {
  const pages: OpenFrontPlayerGame[][] = [];
  for (let offset = 0; offset < games.length; offset += historyPageSize) pages.push(games.slice(offset, offset + historyPageSize));
  return { pages: pages.length ? pages : [[]], index: 0, nextCursor: null, cursors: new Set(), gameIds: new Set(games.map(game => game.gameId)), batches: 0, count: games.length };
}

async function loadElo(session: StatsTabs, refreshCurrent: boolean) {
  assertHistoryCurrent(session);
  let message = session.eloRefreshMessage;
  if (refreshCurrent && (session.eloAttemptedAt === undefined || Date.now()-session.eloAttemptedAt >= 30_000)) {
    session.eloAttemptedAt = Date.now();
    message = undefined;
    session.eloLookup = undefined;
    try {
      const response = await openfrontApi.getPlayerRatings(session.playerId);
      if (!sessionLive(session) || !historyEnabled(session.guildId)) return;
      assertHistoryCurrent(session);
      for (const rating of response.ratings) db.history.recordElo(session.guildId ?? "dm", session.playerId, session.discordId, rating.ladder, rating.rating, Date.parse(rating.observedAt ?? response.observedAt));
      session.eloLookup = { ladders: new Set(response.ratings.map(rating => rating.ladder)), complete: response.complete };
    } catch (error) {
      if (session.historyInvalid) throw error;
      message = error instanceof OpenFrontApiError && error.status === 403
        ? "OpenFront blocked access to its public ranked leaderboard (HTTP 403). The bot cannot refresh Elo until that endpoint allows access. Existing observations remain available."
        : `Current rating could not be refreshed: ${commandErrorMessage(error, session.guildId)} Existing observations remain available.`;
    }
    session.eloRefreshMessage = message;
  }
  if (!sessionLive(session) || !historyEnabled(session.guildId)) return;
  assertHistoryCurrent(session);
  if (session.eloLookup && !session.eloLookup.ladders.has(session.ladder)) message = session.eloLookup.complete
    ? "This player was not found on the selected public ranked ladder. Existing observations are shown below."
    : "This player was not found within the bounded leaderboard lookup. Existing observations are shown below; this does not prove they are unranked.";
  const end = Date.now(), days = session.period === "24h" ? 1 : session.period === "all" ? null : Number(session.period.slice(0, -1));
  const points = db.history.getEloHistory(session.guildId ?? "dm", session.playerId, session.ladder,
    new Date(days === null ? 0 : session.now - days * 86_400_000).toISOString(), new Date(end + 1).toISOString(), end);
  session.elo = { points, ladder: session.ladder, current: points.at(-1)?.rating,
    message: (message ? message + "\n" : "") + "Only real ratings observed by this bot are stored, within the configured history retention. Older Elo cannot be reconstructed from wins or losses." };
}

function eloGraphKey(points: readonly { at: string | number; rating: number }[]): string {
  const hash = createHash("sha256");
  hash.update(String(points.length));
  for (const point of points) hash.update(`\0${point.at}\x1f${point.rating}`);
  return hash.digest("hex");
}

function render(session: StatsTabs, error?: string) {
  let graph: Buffer | null = null;
  if (session.page === "elo") {
    const points = session.elo?.points ?? [];
    if (session.view === "graphs" && points.length) {
      const key = eloGraphKey(points), cached = session.eloGraphs.get(session.ladder);
      if (cached?.key === key) graph = cached.image;
      else { graph = eloLineGraph(points); session.eloGraphs.set(session.ladder, { key, image: graph }); }
    }
  }
  return renderStatsPage(session, historyEnabled(session.guildId), graph, error);
}
