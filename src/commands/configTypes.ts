import type { ClanDraft } from "../setupConfig.js";
import type { HistorySettings } from "../historyStore.js";
import type { BotDatabase, GuildClanConfig, GuildSettings, DebugSettings } from "../db.js";

export type Screen = "home" | "clans" | "access_page" | "diagnostics" | "draft" | "roles" | "logs" | "confirm" | "history";
export interface Session {
  id: string; user: string; guild: string; expires: number; page: number; screen: Screen;
  draft: ClanDraft | null; tag: string | null; snapshot: string; accessRevision: number; debugRevision: number;
  historyDraft: Omit<HistorySettings, "guild_id" | "revision">; historyRevision: number;
  historyDirty?: boolean; busy?: boolean;
}

export const prefix = "clit-config:";
export const clanEditId = (s: Pick<Session, "id" | "tag">, action: string) => `${prefix}${s.id}:${action}:${s.tag ?? "new"}`;
export const clanRoles = [
  ["member_role_id", "Member role", true], ["officer_role_id", "Officer role", false],
  ["leader_role_id", "Leader role", false], ["join_role_id", "Approval role", false],
] as const;

export type ConfigViewData =
  | { kind: "home"; configCount: number; jobs: ReturnType<BotDatabase["getQueueSummary"]> }
  | { kind: "clans"; configs: readonly GuildClanConfig[] }
  | { kind: "access_page"; settings: GuildSettings | null; debug: DebugSettings | null }
  | { kind: "diagnostics"; debug: DebugSettings | null }
  | { kind: "editor" };
