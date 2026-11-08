import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";
import { toEpochSeconds } from "../utils.js";
import { type PlayerStatsSummary, type PlayerStatsType, summarizePlayerStats, winRate } from "../playerStats.js";
import type { AnalyticsMode, AnalyticsPeriod } from "../playerAnalytics.js";
import { label, shortText } from "./formatting.js";
import { alignedBarChart } from "./statsGraph.js";
import { tabPrefix, historyMatchLimit, modes, usesHistoryStats, type StatsTabs, type Analytics } from "./statsTypes.js";

function controls(session: Readonly<StatsTabs>, historyAvailable: boolean): ActionRowBuilder<ButtonBuilder>[] {
  const button = (action: string, title: string, selected = false, disabled = false) => new ButtonBuilder()
    .setCustomId(`${tabPrefix}${session.id}:${action}`).setLabel(title).setStyle(selected ? ButtonStyle.Primary : ButtonStyle.Secondary).setDisabled(disabled);
  const rows = [new ActionRowBuilder<ButtonBuilder>().addComponents(...modes.map(mode => button(mode, modeLabel(mode), session.mode === mode, session.page === "elo"))),
    new ActionRowBuilder<ButtonBuilder>().addComponents(button("stats", "Statistics", session.page === "stats"),
      ...(historyAvailable ? [button("history", "Game history", session.page === "history"), button("elo", "Elo", session.page === "elo")] : []),
      button("buildings", "Buildings", session.page === "buildings"))];
  if (session.page === "history") {
    const state = session.history.get(session.mode), next = !!state && (state.index + 1 < state.pages.length || state.nextCursor !== null);
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(button("previous", "Previous", false, !state || state.index === 0), button("next", "Next", false, !next)));
  } else if (session.page === "elo") rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(button("elo-1v1", "1v1", session.ladder === "1v1"), button("elo-2v2", "2v2", session.ladder === "2v2"), button("elo-ffa", "Ranked FFA", session.ladder === "ffa")));
  rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(button("graphs", "Graphs", session.view === "graphs"), button("numbers", "Numbers", session.view === "numbers")));
  return rows;
}

export function renderStatsPage(session: Readonly<StatsTabs>, historyAvailable: boolean, graph: Buffer | null, error?: string) {
  let embed: EmbedBuilder;
  const files: AttachmentBuilder[] = [];
  if (session.page === "buildings") embed = renderBuildings(session);
  else if (session.page === "history") embed = renderHistory(session, error);
  else if (session.page === "elo") {
    embed = renderElo(session, error);
    if (graph) { files.push(new AttachmentBuilder(graph, { name: "elo-history.png" })); embed.setImage("attachment://elo-history.png"); }
  } else embed = renderStats(session, error);
  return { embeds: [embed], components: controls(session, historyAvailable), files, attachments: [], allowedMentions: { parse: [] as never[] } };
}

function renderHistory(session: StatsTabs, error?: string) {
  const embed = EmbedBuilder.from(session.base), state = session.history.get(session.mode), games = state?.pages[state.index] ?? [];
  const safe = (value: string) => label(shortText(value, 40));
  embed.addFields({ name: `Recorded game history · ${modeLabel(session.mode)}`, value: selectionLabel(session)
    + "\nIncomplete games have no final result and are excluded from win rate." });
  if (error) embed.addFields({ name: "History could not be refreshed", value: shortText(error, 1024) });
  if (!games.length && !error) embed.addFields({ name: "Recorded games", value: "No recorded games were returned for this player and filter." });
  for (const game of games) {
    const epoch = toEpochSeconds(game.start), result = game.result === "victory" ? "Victory" : game.result === "defeat" ? "Defeat" : "Incomplete / no final result";
    embed.addFields({ name: `${result} · ${safe(game.map)}`, value: `${epoch === null ? "Unknown date" : `<t:${epoch}:f>`} · ${duration(game.durationSeconds)}\n`
      + `${safe(game.mode)} · ${safe(game.type)}${game.rankedType ? ` · ${safe(game.rankedType)}` : ""} · ${game.totalPlayers === null ? "Unknown player count" : `${game.totalPlayers} players`}\n`
      + `Recorded as ${safe(game.username)}${game.clanTag ? ` [${safe(game.clanTag)}]` : ""}\nMatch ID: ${safe(game.gameId)}` });
  }
  if (games.length) {
    const wins = games.filter(game => game.result === "victory").length, losses = games.filter(game => game.result === "defeat").length;
    const results = [{ name: "Wins", value: BigInt(wins) }, { name: "Losses", value: BigInt(losses) }, { name: "Incomplete", value: BigInt(games.length - wins - losses) }];
    embed.addFields({ name: `This page · ${winRate(BigInt(wins), BigInt(wins + losses))} completed win rate`, value: session.view === "graphs" ? alignedBarChart(results) : numericRows(results) });
  }
  const analytics = session.analytics.get(session.mode);
  if (usesHistoryStats(session) && analytics) embed.addFields({ name: "History coverage", value: coverageLabel(analytics) });
  embed.setFooter({ text: `${scopeLabel(session.scope)} · history page ${(state?.index ?? 0) + 1} · ${usesHistoryStats(session) ? "bounded matching history" : `up to ${historyMatchLimit} recent matches per mode`} · history can differ from lifetime totals` });
  return embed;
}

function renderStats(session: StatsTabs, error?: string) {
  const embed = EmbedBuilder.from(session.base);
  if (error) embed.addFields({ name: "Statistics could not be refreshed", value: shortText(error, 1024) });
  if (usesHistoryStats(session)) {
    const result = session.analytics.get(session.mode);
    embed.addFields({ name: "Match selection", value: selectionLabel(session) });
    embed.addFields({ name: "Building stats", value: "Open **Buildings** for lifetime cities, ports, defense posts, factories and missile silos. Use **Graphs** or **Numbers** to change the display. Period and map filters apply to match results." });
    if (!result) { embed.addFields({ name: "Recorded statistics", value: "The selected history could not be loaded. Use Statistics to try again." }); return embed; }
    embed.addFields({ name: `${modeLabel(session.mode)} · recorded results`, value: `**Games:** ${result.total.toLocaleString("en-US")} · **Completed win rate:** ${result.winRate}\n**Wins:** ${result.wins.toLocaleString("en-US")} · **Losses:** ${result.losses.toLocaleString("en-US")} · **Incomplete:** ${result.incomplete.toLocaleString("en-US")}` });
    const rows = [{ name: "Wins", value: BigInt(result.wins) }, { name: "Losses", value: BigInt(result.losses) }, { name: "Incomplete", value: BigInt(result.incomplete) }];
    if (session.view === "graphs") embed.addFields({ name: "Results", value: alignedBarChart(rows) });
    if (result.averageDurationSeconds !== null) embed.addFields({ name: "Average match duration", value: duration(result.averageDurationSeconds), inline: true });
    if (result.maps.length) embed.addFields({ name: session.map ? "Selected map performance" : "Map performance · most played", value: shortText(result.maps.slice(0, 8).map(map => `**${label(shortText(map.map, 40))}:** ${map.total} games · ${map.wins}W / ${map.losses}L · ${map.winRate}`).join("\n"), 1024) });
    embed.addFields({ name: "History coverage", value: coverageLabel(result) });
    embed.setFooter({ text: `${scopeLabel(session.scope)} · ${modeLabel(session.mode)} · dated/map-filtered history has no building counters` });
    return embed;
  }
  const stats = lifetimeSummary(session);
  const title = `${modeLabel(session.mode)} Stats`;
  if (!stats) {
    embed.addFields({ name: title, value: "No recorded statistics were provided by OpenFront for this scope and mode." });
    embed.setFooter({ text: `${scopeLabel(session.scope)} · ${modeLabel(session.mode)} · all time` }); return embed;
  }
  addLifetime(embed, stats, title, session.view);
  const incomplete = stats.partial || stats.buildings.some(item => item.partial) || stats.details.some(item => item.partial);
  embed.setFooter({ text: `${scopeLabel(session.scope)} · ${modeLabel(session.mode)} · lifetime totals${incomplete ? " · some counters unavailable or partial" : ""}` });
  return embed;
}

function lifetimeSummary(session: StatsTabs) {
  const filter = session.mode === "all" ? undefined : session.mode === "team" ? "teams" : session.mode;
  return summarizePlayerStats(session.stats, filter, { type: session.scope, includeRanked: true });
}

function renderBuildings(session: StatsTabs) {
  const stats = lifetimeSummary(session);
  const buildings = stats?.buildings ?? ["Cities", "Ports", "Defense posts", "Factories", "Missile silos"]
    .map(name => ({ name, value: null, partial: false }));
  const embed = EmbedBuilder.from(session.base)
    .addFields({ name: "Building stats · lifetime totals", value: `${scopeLabel(session.scope)} · ${modeLabel(session.mode)}\nPeriod and map filters do not apply to these building totals.` },
      { name: "Buildings built", value: session.view === "graphs" ? alignedBarChart(buildings) : numericRows(buildings) });
  if (session.view === "graphs") embed.addFields({ name: "Exact available building totals", value: numericRows(buildings) });
  if (!stats) embed.addFields({ name: "Building data unavailable", value: "OpenFront did not provide building counters for this mode and scope." });
  const partial = buildings.some(item => item.partial || item.value === null);
  embed.setFooter({ text: `${scopeLabel(session.scope)} · ${modeLabel(session.mode)} · lifetime buildings${partial ? " · some counters unavailable or partial" : ""}` });
  return embed;
}

function addLifetime(embed: EmbedBuilder, stats: PlayerStatsSummary, title: string, view: "graphs" | "numbers") {
  const number = (value: bigint) => value.toLocaleString("en-US");
  embed.addFields({ name: title, value: `**Games:** ${number(stats.games)} · **Win rate:** ${winRate(stats.wins, stats.games)}\n**Wins:** ${number(stats.wins)} · **Losses:** ${number(stats.losses)}` });
  if (view === "graphs") embed.addFields({ name: "Wins / losses", value: alignedBarChart([{ name: "Wins", value: stats.wins }, { name: "Losses", value: stats.losses }]) });
  embed.addFields({ name: "Buildings built · lifetime totals", value: view === "graphs" ? alignedBarChart(stats.buildings) : numericRows(stats.buildings) });
  const details = view === "graphs" ? stats.details : stats.details.filter(item => !/^(Cities|Ports|Defense posts|Factories|Missile silos) built$/.test(item.name));
  let lines: string[] = [], continued = false;
  const flush = () => { embed.addFields({ name: continued ? "Lifetime totals (continued)" : "Lifetime totals", value: lines.join("\n") }); lines = []; continued = true; };
  for (const item of details) { const line = `${item.name}: **${number(item.value)}**${item.partial ? " (partial)" : ""}`; if (lines.join("\n").length + line.length + 1 > 1024) flush(); lines.push(line); }
  if (lines.length) flush();
}

function renderElo(session: StatsTabs, error?: string) {
  const embed = EmbedBuilder.from(session.base).addFields({ name: `Ranked Elo over time · ${session.ladder === "ffa" ? "FFA" : session.ladder}`, value: "Account ranked rating, independent of map, match scope and game-mode filters. Only the selected period applies to this page." });
  if (error) embed.addFields({ name: "Elo could not be refreshed", value: shortText(error, 1024) });
  const points = session.elo?.points ?? [];
  if (session.elo?.current !== undefined) embed.addFields({ name: "Latest observed Elo", value: session.elo.current.toLocaleString("en-US"), inline: true });
  if (session.elo?.message) embed.addFields({ name: "Rating coverage", value: shortText(session.elo.message, 1024) });
  if (!points.length && !error) embed.addFields({ name: "Recorded rating history", value: "No dated rating samples are available for this period." });
  else if (points.length && session.view === "numbers") embed.addFields({ name: "Recent observed rating samples", value: shortText(points.slice(-10).map(point => `${new Date(point.at).toISOString().replace("T", " ").slice(0, 16)} UTC: **${point.rating.toLocaleString("en-US")}**`).join("\n"), 1024) });
  if (points.length === 1) embed.addFields({ name: "Tracking has started", value: "One observation is a point. At least two dated observations are needed to show a change over time." });
  if (points.length > 1) embed.addFields({ name: "Reading the chart", value: "Lines connect observed ratings. Ratings between samples are unknown; the line does not reconstruct them." });
  embed.setFooter({ text: `${periodLabel(session.period)} · observed ranked ratings · gaps have no reconstructed values` });
  return embed;
}

function selectionLabel(session: StatsTabs) { return `${scopeLabel(session.scope)} · ${modeLabel(session.mode)} · ${periodLabel(session.period)}${session.map ? `\nMap: **${label(session.map)}** (exact name)` : ""}`; }
function coverageLabel(result: Analytics) {
  const coverage = result.coverage;
  return `${coverage.complete ? "Complete for the history returned by OpenFront in this selection." : "Partial selection; more matching results may exist."}\n`
    + `${coverage.scanned.toLocaleString("en-US")} records scanned across ${coverage.pages} API page(s). Stop: ${coverage.reason.replaceAll("_", " ")}. History can differ from lifetime account totals.`;
}
function modeLabel(mode: AnalyticsMode) { return mode === "ffa" ? "Free For All" : mode === "team" ? "Teams" : mode === "hvn" ? "Humans Vs Nations" : mode === "ranked" ? "Ranked" : "All modes"; }
function periodLabel(period: AnalyticsPeriod) { return period === "all" ? "All time" : period === "24h" ? "Last 24 hours" : `Last ${period.slice(0, -1)} days`; }
function scopeLabel(scope: PlayerStatsType) { return scope === "all" ? "All public, private and singleplayer matches" : scope === "public" ? "Public matches" : scope === "private" ? "Private matches" : "Singleplayer matches"; }
function duration(seconds: number) { const minutes = Math.floor(seconds / 60); return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : minutes ? `${minutes}m` : "Under 1m"; }
function numericRows(rows: { name: string; value: bigint | null; partial?: boolean }[]) { return rows.map(item => `${item.name}: ${item.value === null ? "Unavailable" : `**${item.value.toLocaleString("en-US")}**${item.partial ? " (partial)" : ""}`}`).join("\n"); }
