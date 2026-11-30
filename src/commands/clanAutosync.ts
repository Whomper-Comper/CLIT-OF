import type { Guild } from "discord.js";
import { openfrontApi } from "../api.js";
import type { ClanSyncService } from "../clanSync.js";
import { db } from "../db.js";
import { humanMemberLinks } from "../memberLinks.js";
import { CommandError, identityBindingCurrent } from "./support.js";

const activeGuilds = new Set<string>();
const maxClans = 10;

function parseTags(input: string): string[] {
  const tags = [...new Set(input.toUpperCase().split(/[,\s]+/).filter(Boolean))];
  if (tags.some(tag => !/^[A-Z0-9]{2,5}$/.test(tag))) {
    throw new CommandError("Use clan tags of 2–5 letters or digits, separated by commas or spaces.");
  }
  return tags;
}

export async function runClanAutosync(guild: Guild, include: string, exclude: string, sync: ClanSyncService, authorize: () => Promise<void>): Promise<string> {
  const allowed = new Set(parseTags(include));
  const omitted = new Set(parseTags(exclude));
  if (activeGuilds.has(guild.id)) throw new CommandError("Auto sync is already running in this server.");
  activeGuilds.add(guild.id);
  try {
    await authorize();
    let members = await guild.members.fetch();
    await authorize();
    const links = humanMemberLinks(db.getEffectiveLinks(guild.id), members);
    const discovered = new Set<string>();
    const assertLink = (link: (typeof links)[number], currentLinks?: Map<string, (typeof links)[number]>) => {
      const member = (guild.members.cache ?? members).get(link.discord_id);
      const valid = currentLinks
        ? (() => { const cur = currentLinks.get(link.discord_id); return !!cur && cur.openfront_id === link.openfront_id && cur.linked_at === link.linked_at; })()
        : identityBindingCurrent(guild.id, link);
      if (!members.has(link.discord_id) || !member || member.user.bot || !valid) {
        throw new CommandError("Server membership or identity links changed during clan discovery. Run Auto sync again.");
      }
    };
    const assertBindings = () => {
      const currentLinks = new Map(db.getEffectiveLinks(guild.id).map(link => [link.discord_id, link]));
      for (const link of links) assertLink(link, currentLinks);
    };
    const authorizeProvision = async () => { await authorize(); assertBindings(); };
    for (const link of links) {
      const profile = await openfrontApi.getPlayerProfile(link.openfront_id, { fresh: true });
      await authorize();
      assertLink(link);
      if (!profile || !Array.isArray(profile.clans)) {
        throw new CommandError("Could not discover every linked member's clans. No new mappings were created; try again later.");
      }
      for (const clan of profile.clans) {
        const tag = clan.tag.trim().toUpperCase();
        if (/^[A-Z0-9]{2,5}$/.test(tag) && (!allowed.size || allowed.has(tag)) && !omitted.has(tag)) discovered.add(tag);
      }
    }
    // Provision only from a complete discovery whose identity/roster evidence is still current.
    members = await guild.members.fetch();
    await authorizeProvision();
    const tags = [...discovered].sort();
    if (!tags.length) throw new CommandError("No clans from currently linked server members match these filters.");
    if (tags.length > maxClans) throw new CommandError("Auto sync can run for up to 10 clans at once. Narrow the whitelist or add blacklist tags.");
    const saved = new Map(db.getGuildConfigs(guild.id).map(config => [config.clan_tag, config]));
    for (const tag of tags) {
      if (!saved.has(tag) && !await openfrontApi.clanExists(tag)) {
        throw new CommandError(`OpenFront could not find [${tag}]. Check the tag and try again.`);
      }
    }
    const configs = [];
    for (const tag of tags) {
      await authorizeProvision();
      configs.push(saved.get(tag) ?? await sync.createClanMemberMapping(guild, tag, authorizeProvision));
    }
    const results = await sync.syncGuildClans(guild, configs, authorize);
    return ["Auto sync finished. Only current server members with a bot link were checked.",
      ...results.map(({ config, results, error }) => {
        const added = results.reduce((sum, entry) => sum + entry.rolesAdded.length, 0);
        const removed = results.reduce((sum, entry) => sum + entry.rolesRemoved.length, 0);
        const failures = results.filter(entry => entry.error).length + Number(!!error);
        return `[${config.clan_tag}]: ${added} roles added, ${removed} removed, ${failures} failed checks.`;
      })].join("\n");
  } finally {
    activeGuilds.delete(guild.id);
  }
}
