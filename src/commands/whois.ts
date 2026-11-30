import { randomUUID } from "node:crypto";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChatInputCommandInteraction, EmbedBuilder, MessageFlags,
  SlashCommandBuilder, type Interaction } from "discord.js";
import { db, type LinkedUser } from "../db.js";
import { openfrontApi, type OpenFrontPlayerProfile } from "../api.js";
import { extractDiscordId, toEpochSeconds } from "../utils.js";
import { ExpiringSessions } from "../expiringSessions.js";
import { CommandError, identityBindingCurrent, label, playerId, profileLink, shortText, throttle } from "./support.js";

/** Ten lines of at most 100 characters always fit Discord's 1024-character field limit. */
export const whoisClansPerPage = 10;
const clanLineLimit = 100, sessionLifetime = 10 * 60_000, whoisPrefix = "whois:";

interface WhoisCard {
  title: string; color: number; description: string | null;
  fields: { name: string; value: string; inline?: boolean }[];
  clans: string[] | null; clanNotice: string; created: number | null;
}
interface WhoisSession {
  id: string; userId: string; guildId: string | null; messageId: string | null;
  link: LinkedUser | null; card: WhoisCard; page: number; expiresAt: number;
}
const sessions = new ExpiringSessions<WhoisSession>(500, session => session.expiresAt);

function pageCount(card: WhoisCard): number {
  return card.clans?.length ? Math.ceil(card.clans.length / whoisClansPerPage) : 1;
}

/** Render one page of the identity card; other fields stay identical across pages. */
export function renderWhoisPage(card: WhoisCard, page: number, sessionId?: string) {
  const pages = pageCount(card), current = Math.min(Math.max(1, page), pages);
  const embed = new EmbedBuilder().setTitle(card.title).setColor(card.color).addFields(...card.fields);
  if (card.description) embed.setDescription(card.description);
  if (card.clans?.length) {
    const start = (current - 1) * whoisClansPerPage;
    embed.addFields({ name: pages > 1 ? `Clans (${card.clans.length}) — page ${current}/${pages}` : "Clans",
      value: card.clans.slice(start, start + whoisClansPerPage).join("\n") });
  } else embed.addFields({ name: "Clans", value: card.clanNotice });
  if (card.created !== null) embed.addFields({ name: "OpenFront Account Created", value: `<t:${card.created}:D>`, inline: true });
  embed.setFooter({ text: "Use /stats for results, maps, game history and Elo." });
  const components = pages > 1 && sessionId ? [new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${whoisPrefix}${sessionId}:previous`).setLabel("Previous clans")
      .setStyle(ButtonStyle.Secondary).setDisabled(current <= 1),
    new ButtonBuilder().setCustomId(`${whoisPrefix}${sessionId}:next`).setLabel("Next clans")
      .setStyle(ButtonStyle.Secondary).setDisabled(current >= pages))] : [];
  return { embeds: [embed], components, allowedMentions: { parse: [] as [] } };
}

/** Identity lookup stays small; match results and charts live in /stats. */
export const whoisCommand = {
  data: new SlashCommandBuilder().setName("whois").setDescription("Find someone's linked Discord and OpenFront identity")
    .addUserOption(option => option.setName("user").setDescription("Discord user to look up"))
    .addStringOption(option => option.setName("openfront_id").setDescription("OpenFront public ID, profile URL, or Discord ID")),
  async execute(interaction: ChatInputCommandInteraction) {
    const user = interaction.options.getUser("user");
    const input = interaction.options.getString("openfront_id")?.trim();
    if (Boolean(user) === Boolean(input)) throw new CommandError("Provide exactly one of `user` or `openfront_id`.");
    throttle(`whois:${interaction.user.id}`, 3000);
    await interaction.deferReply();
    const discordId = user?.id ?? (input ? extractDiscordId(input) : null);
    let link: LinkedUser | null;
    let id: string;
    if (discordId) {
      link = interaction.guildId ? db.getEffectiveLink(interaction.guildId, discordId) : db.getUserByDiscordId(discordId);
      if (!link) throw new CommandError(`Discord user <@${discordId}> has no link available here.`);
      id = link.openfront_id;
    } else {
      id = playerId(input!);
      link = interaction.guildId ? db.getEffectiveLinkByOpenFrontId(interaction.guildId, id) : db.getUserByOpenFrontId(id);
    }
    let profile: OpenFrontPlayerProfile | null = null;
    let unavailable = false;
    try { profile = await openfrontApi.getPlayerProfile(id); }
    catch (error) { if (!link) throw error; unavailable = true; }
    if (!identityBindingCurrent(interaction.guildId, link)) throw new CommandError("The identity link changed while loading. Run `/whois` again.");
    if (!profile && !link) throw new CommandError("That OpenFront profile was not found, and no link is available here.");
    const name = profile?.username || link?.openfront_username || id;
    const connectedId = link?.discord_id ?? (profile?.user?.id ? extractDiscordId(profile.user.id) : null);
    const fields: WhoisCard["fields"] = [{ name: "OpenFront Profile", value: profileLink(id, name) },
      { name: "Public ID", value: id, inline: true },
      { name: "Discord User", value: connectedId ? `<@${connectedId}>` : "No linked Discord user", inline: true }];
    if (link) fields.push({ name: "Link Scope", value: link.verified_method === "admin_manual" ? "Approved in this server" : "Verified bot-wide", inline: true });
    const card: WhoisCard = {
      title: shortText(`Identity: ${label(name)}`, 256), color: unavailable ? 0xf59e0b : 0x3b82f6, fields,
      description: unavailable ? "OpenFront is unavailable. Showing the saved identity link."
        : !profile ? "The saved link remains, but its OpenFront profile was not found." : null,
      clans: profile?.clans?.length ? profile.clans.map(clan =>
        shortText(`• **[${label(clan.tag)}]** ${label(clan.name)} — ${label(clan.role)}`, clanLineLimit)) : null,
      clanNotice: unavailable ? "OpenFront API is unavailable; live membership could not be checked."
        : !profile ? "Live membership could not be checked."
        : !profile.clans ? "Clan membership was not included in the API response."
        : "No current clan memberships.",
      created: profile ? toEpochSeconds(profile.createdAt) : null,
    };
    if (pageCount(card) === 1) {
      await interaction.editReply(renderWhoisPage(card, 1));
      return;
    }
    const session: WhoisSession = { id: randomUUID(), userId: interaction.user.id, guildId: interaction.guildId,
      messageId: null, link, card, page: 1, expiresAt: Date.now() + sessionLifetime };
    sessions.set(session.id, session);
    try {
      const message = await interaction.editReply(renderWhoisPage(card, 1, session.id));
      session.messageId = message?.id ?? null;
    } catch (error) { sessions.delete(session.id); throw error; }
  },
};

/** Clan page buttons: invoker-only, bound to the original message, and invalidated by identity changes. */
export async function handleWhoisInteraction(interaction: Interaction): Promise<boolean> {
  if (!interaction.isButton() || !interaction.customId.startsWith(whoisPrefix)) return false;
  const [, id, action, extra] = interaction.customId.split(":");
  if (extra !== undefined || (action !== "previous" && action !== "next")) return false;
  const reject = async (content: string) => {
    await interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    return true;
  };
  const session = sessions.get(id);
  if (!session) return reject("These clan pages expired. Run `/whois` again to refresh them.");
  if (interaction.user.id !== session.userId) return reject("Only the person who ran `/whois` can change these pages.");
  if (interaction.guildId !== session.guildId || !session.messageId || interaction.message.id !== session.messageId)
    return reject("These controls belong to a different `/whois` message. Run `/whois` again.");
  if (!identityBindingCurrent(session.guildId, session.link)) {
    sessions.delete(id);
    await interaction.update({ components: [], allowedMentions: { parse: [] } });
    await interaction.followUp({ content: "The identity link changed. Run `/whois` again.", flags: MessageFlags.Ephemeral });
    return true;
  }
  session.page = Math.min(Math.max(1, session.page + (action === "next" ? 1 : -1)), pageCount(session.card));
  await interaction.update(renderWhoisPage(session.card, session.page, session.id));
  return true;
}
