export interface Rule {
  id?: string;
  name?: string;
  map?: string;
  mode?: string;
  category?: string;
  min?: number;
  max?: number;
}
export interface Lobby {
  source: string;
  id: string;
  map: string | null;
  mode: string | null;
  category: string;
  players: number;
  capacity: number | null;
  startsAt: number | null;
  restricted: boolean;
}
export interface LobbySnapshot {
  observedAt: number;
  lobbies: Lobby[];
}
export const normalize = (s: string): string => s.trim().toLowerCase();
export function normalizeLobby(
  raw: any,
  source: string,
  serverTime: number,
  now: number,
): Lobby {
  const config = raw.gameConfig;
  const deadline =
    raw.startsAt ??
    (raw.publicGameType === "hosted" ? raw.autoStartAt : undefined);
  return {
    source,
    id: raw.gameID,
    map: typeof config?.gameMap === "string" ? config.gameMap : null,
    mode:
      typeof config?.playerTeams === "string" &&
      config.playerTeams === "Humans Vs Nations"
        ? "Humans Vs Nations"
        : typeof config?.gameMode === "string"
          ? config.gameMode
          : null,
    category: raw.publicGameType,
    players: raw.numClients,
    capacity:
      Number.isSafeInteger(config?.maxPlayers) && config.maxPlayers > 0
        ? config.maxPlayers
        : null,
    startsAt: Number.isSafeInteger(deadline)
      ? now + deadline - serverTime
      : null,
    restricted:
      config?.trusted === true || (config?.allowedPublicIds?.length ?? 0) > 0,
  };
}
export interface NormalizedLobby {
  lobby: Lobby;
  map: string | null;
  mode: string | null;
  category: string;
}
export interface NormalizedRule {
  map: string | undefined;
  mode: string | undefined;
  category: string | undefined;
  min: number | undefined;
  max: number | undefined;
}
export function normalizeRule(rule: Rule): NormalizedRule {
  return {
    map: rule.map ? normalize(rule.map) : undefined,
    mode: rule.mode ? normalize(rule.mode) : undefined,
    category: rule.category ? normalize(rule.category) : undefined,
    min: rule.min,
    max: rule.max,
  };
}
export function eligibleNormalizedLobbies(lobbies: readonly Lobby[], now: number): NormalizedLobby[] {
  const result: NormalizedLobby[] = [];
  for (const lobby of lobbies) {
    if (
      lobby.restricted ||
      lobby.capacity === null ||
      lobby.players >= lobby.capacity ||
      lobby.startsAt === null ||
      lobby.startsAt <= now
    ) continue;
    result.push({
      lobby,
      map: lobby.map !== null ? normalize(lobby.map) : null,
      mode: lobby.mode !== null ? normalize(lobby.mode) : null,
      category: normalize(lobby.category),
    });
  }
  return result;
}
export function matchesNormalized(rule: NormalizedRule, entry: NormalizedLobby): boolean {
  return (
    (!rule.map || (entry.map !== null && rule.map === entry.map)) &&
    (!rule.mode || (entry.mode !== null && rule.mode === entry.mode)) &&
    (!rule.category || rule.category === entry.category) &&
    (rule.min === undefined || entry.lobby.players >= rule.min) &&
    (rule.max === undefined || entry.lobby.players <= rule.max)
  );
}
export function matches(rule: Rule, lobby: Lobby, now: number): boolean {
  if (
    lobby.restricted ||
    lobby.capacity === null ||
    lobby.players >= lobby.capacity ||
    lobby.startsAt === null ||
    lobby.startsAt <= now
  )
    return false;
  return (
    (!rule.map ||
      (lobby.map !== null && normalize(rule.map) === normalize(lobby.map))) &&
    (!rule.mode ||
      (lobby.mode !== null &&
        normalize(rule.mode) === normalize(lobby.mode))) &&
    (!rule.category ||
      normalize(rule.category) === normalize(lobby.category)) &&
    (rule.min === undefined || lobby.players >= rule.min) &&
    (rule.max === undefined || lobby.players <= rule.max)
  );
}
