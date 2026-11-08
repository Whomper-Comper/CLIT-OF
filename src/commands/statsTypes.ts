import type { EmbedBuilder } from "discord.js";
import type { OpenFrontPlayerGame } from "../historyTypes.js";
import type { PlayerStatsType } from "../playerStats.js";
import type { AnalyticsMode, AnalyticsPeriod, loadPlayerAnalytics } from "../playerAnalytics.js";
import type { RatingGraphPoint } from "./statsLineGraph.js";

export type Analytics = NonNullable<Awaited<ReturnType<typeof loadPlayerAnalytics>>>;
export type Ladder = "1v1" | "2v2" | "ffa";
export interface HistoryPages {
  pages: OpenFrontPlayerGame[][]; index: number; nextCursor: string | null;
  cursors: Set<string>; gameIds: Set<string>; batches: number; count: number;
}
export interface StatsTabs {
  id: string; userId: string; guildId: string | null; messageId: string | null; playerId: string; discordId: string | null;
  expiresAt: number; now: number; busy: boolean; base: EmbedBuilder; stats: unknown; identityVersion: string | null;
  mode: AnalyticsMode; view: "graphs" | "numbers"; scope: PlayerStatsType; period: AnalyticsPeriod;
  map?: string; page: "stats" | "buildings" | "history" | "elo"; ladder: Ladder;
  history: Map<AnalyticsMode, HistoryPages>; analytics: Map<AnalyticsMode, Analytics>;
  elo?: { points: RatingGraphPoint[]; current?: number; message?: string; ladder: Ladder };
  eloAttemptedAt?: number; eloRefreshMessage?: string;
  eloLookup?: { ladders: Set<Ladder>; complete: boolean };
  eloGraphs: Map<Ladder, { key: string; image: Buffer | null }>;
  historyRevision: number; historyInvalid?: string;
}

export const tabPrefix = "stats-pages:", historyMatchLimit = 100;
export const modes: AnalyticsMode[] = ["ffa", "team", "hvn", "ranked", "all"];
export const periods: AnalyticsPeriod[] = ["all", "24h", "7d", "30d", "90d", "365d"];
export const usesHistoryStats = (session: StatsTabs) => session.period !== "all" || !!session.map;
