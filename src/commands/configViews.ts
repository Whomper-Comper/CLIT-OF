import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType,
  EmbedBuilder, RoleSelectMenuBuilder, StringSelectMenuBuilder,
} from "discord.js";
import { label, shortText } from "./formatting.js";
import { prefix, clanRoles, clanEditId, type Session, type ConfigViewData } from "./configTypes.js";

const button = (s: Session, action: string, text: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(`${prefix}${s.id}:${action}`).setLabel(text).setStyle(style);
const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);

export function renderConfig(s: Readonly<Session>, data: ConfigViewData, allowed: boolean, notice = "") {
  const embed = new EmbedBuilder().setTitle(allowed ? "OpenFront server configuration" : "Set or recover clan access")
    .setColor(0x3b82f6).setFooter({ text: "Private menu · expires after 10 minutes · every change rechecks access" });
  const components: ActionRowBuilder<any>[] = [];
  if (data.kind === "home") {
    const { configCount, jobs } = data;
    embed.setDescription(`Choose a settings page. Existing clan settings save immediately.${notice ? `\n\n${notice}` : ""}`)
      .addFields({ name: "Server summary", value: `**Configured clans:** ${configCount}\n**Role jobs:** ${jobs.pending} queued (${jobs.retrying} retrying)` });
    components.push(row(button(s, "clans", "Clans", ButtonStyle.Primary), button(s, "access_page", "Access"),
      button(s, "history", "History & recaps"), button(s, "diagnostics", "Diagnostics")));
    components.push(row(button(s, "close", "Close")));
  } else if (data.kind === "access_page") {
    const { settings, debug } = data;
    const debugRole = debug?.debug_role_id;
    embed.setTitle("Configuration access")
      .setDescription(`Both role selectors save immediately. Manage Server permission can recover configuration access.${notice ? `\n\n${notice}` : ""}`)
      .addFields(
        { name: "Config role", value: `${settings ? `<@&${settings.manager_role_id}>` : "Not selected"}\nRequired for other /clan actions, including for administrators.` },
        { name: "Debug role", value: `${debugRole ? `<@&${debugRole}>` : "Disabled"}\nClear the selector to disable /debug.` },
      );
    const accessSelect = new RoleSelectMenuBuilder().setCustomId(`${prefix}${s.id}:access`)
      .setPlaceholder("Set config role (saves immediately)").setMinValues(1).setMaxValues(1);
    if (settings?.manager_role_id) accessSelect.setDefaultRoles(settings.manager_role_id);
    const debugSelect = new RoleSelectMenuBuilder().setCustomId(`${prefix}${s.id}:debug_access`)
      .setPlaceholder("Set debug role (clear to disable; saves immediately)").setMinValues(0).setMaxValues(1);
    if (debugRole) debugSelect.setDefaultRoles(debugRole);
    components.push(new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(accessSelect),
      new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(debugSelect));
    components.push(row(button(s, "home", "Back"), button(s, "close", "Close")));
  } else if (data.kind === "clans") {
    const { configs } = data;
    const pages = Math.max(1, Math.ceil(configs.length / 25));
    const choices = configs.slice(s.page * 25, (s.page + 1) * 25);
    embed.setTitle("Clan configuration").setDescription(`Choose a clan to edit, or create one. Edits to existing clans save immediately.${notice ? `\n\n${notice}` : ""}`);
    if (choices.length) components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`${prefix}${s.id}:clan`).setPlaceholder(`Edit a clan · page ${s.page + 1}/${pages}`)
      .addOptions(choices.map((c) => ({ label: shortText(`[${c.clan_tag}]`, 100), value: c.clan_tag, description: `Sync every ${c.sync_interval_mins} minutes` })))));
    components.push(row(button(s, "new", "New clan", ButtonStyle.Primary), button(s, "autosync", "Auto sync"), button(s, "previous", "Previous").setDisabled(s.page === 0),
      button(s, "next", "Next").setDisabled(s.page >= pages - 1)));
    components.push(row(button(s, "home", "Back"), button(s, "close", "Close")));
  } else if (data.kind === "diagnostics") {
    const { debug } = data;
    embed.setTitle("Configuration diagnostics").setDescription("Run a fresh check of bot permissions and clan mappings, or inspect linked-member coverage.")
      .addFields({ name: "Replies and errors", value: `**Verbose errors:** ${debug?.verbose_errors ? "On" : "Off"}\n**Ordinary private replies:** ${debug?.ephemeral_replies === 0 ? "Off (public)" : "On"}\nUse /debug with the debug role to change these settings.` });
    components.push(row(button(s, "doctor", "Run diagnostics", ButtonStyle.Primary), button(s, "coverage", "Link coverage")));
    components.push(row(button(s, "home", "Back"), button(s, "close", "Close")));
  } else if (s.screen === "history") {
    const h = s.historyDraft, on = (value: number) => value ? "On" : "Off";
    embed.setTitle("Match history and weekly recap settings")
      .setDescription(`**Status:** ${s.historyDirty ? "Unsaved changes" : "Saved settings"}. Changes require Save.${notice ? `\n\n${notice}` : ""}`)
      .addFields(
        { name: "Available history", value: `**Clan match commands:** ${on(h.clan_history_enabled)}\n**Player history / Elo:** ${on(h.player_history_enabled)}`, inline: true },
        { name: "Collection and retention", value: `**Automatic collection:** ${on(h.collection_enabled)} · every ${h.poll_minutes} minutes\n**Retention:** ${h.retention_days} days`, inline: true },
        { name: "Weekly recap", value: `**Weekly recap:** ${on(h.weekly_enabled)}\n**Destination:** ${h.channel_id ? `<#${h.channel_id}>` : "Not selected"}\n**Schedule:** ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][h.weekly_day]} at ${String(h.weekly_hour).padStart(2, "0")}:00 (${h.timezone})` },
        { name: "What the reports cover", value: "Recaps describe the previous completed week. Match collection initially backfills seven days; partial coverage is labelled. Elo observations start when collected, use the saved retention, and require an accessible public leaderboard." },
      );
    const toggle = (action: string, title: string, enabled: number) => button(s, action, `${title}: ${on(enabled)}`, enabled ? ButtonStyle.Success : ButtonStyle.Secondary);
    components.push(row(toggle("history_clans", "Clan history", h.clan_history_enabled), toggle("history_players", "Player history / Elo", h.player_history_enabled),
      toggle("history_collect", "Collect", h.collection_enabled), toggle("history_weekly", "Weekly", h.weekly_enabled), button(s, "history_timing", "Timing / retention")));
    const channel = new ChannelSelectMenuBuilder().setCustomId(`${prefix}${s.id}:history_channel`).setPlaceholder("Weekly recap channel (clear to disable recap)")
      .setChannelTypes(ChannelType.GuildText).setMinValues(0).setMaxValues(1);
    if (h.channel_id) channel.setDefaultChannels(h.channel_id);
    components.push(new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(channel));
    components.push(row(button(s, "history_save", "Save", ButtonStyle.Success), button(s, "home", "Back"), button(s, "history_cancel", "Cancel")));
  } else if (s.draft) {
    const d = s.draft;
    const role = (id: string | null) => id ? `<@&${id}>` : "Not selected";
    const navigation = (back: "draft" | "clans") => s.tag ? row(button(s, back, "Back"))
      : row(button(s, back, "Back"), button(s, "save", "Create clan", ButtonStyle.Success), button(s, "cancel", "Cancel"));
    embed.setTitle(`Clan settings · ${s.screen === "roles" ? "Roles" : s.screen === "logs" ? "Logging" : "General"}`)
      .setDescription(`**Clan:** ${label(d.clan_tag) || "New clan"}\n**Status:** ${s.tag ? "Saved settings" : "New clan draft"}\n\n${notice || (s.tag ? "Changes save immediately." : "Enter the exact OpenFront tag and choose a member role, then select Create clan.")}`)
      .addFields(
        { name: "Clan roles", value: `**Member:** ${role(d.member_role_id)}\n**Officer:** ${role(d.officer_role_id)}\n**Leader:** ${role(d.leader_role_id)}`, inline: true },
        { name: "Approval and logging", value: `**Approval:** ${role(d.join_role_id)}\n**Logs:** ${d.log_channel_id ? `<#${d.log_channel_id}>` : "Off"}`, inline: true },
        { name: "Role synchronization", value: `**Sync interval:** ${d.sync_interval_mins} minutes`, inline: true },
      );
    if (s.screen === "roles") {
      for (const [field, title, required] of clanRoles) {
        const select = new RoleSelectMenuBuilder().setCustomId(clanEditId(s, field)).setPlaceholder(title)
          .setMinValues(required ? 1 : 0).setMaxValues(1);
        if (d[field]) select.setDefaultRoles(d[field]!);
        components.push(new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(select));
      }
      components.push(navigation("draft"));
    } else if (s.screen === "logs") {
      const select = new ChannelSelectMenuBuilder().setCustomId(clanEditId(s, "log_channel_id")).setPlaceholder("Optional log channel")
        .setChannelTypes(ChannelType.GuildText).setMinValues(0).setMaxValues(1);
      if (d.log_channel_id) select.setDefaultChannels(d.log_channel_id);
      components.push(new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(select));
      components.push(navigation("draft"));
    } else if (s.screen === "confirm") {
      embed.setColor(0xef4444).setFields([]).setDescription(`Remove **[${label(d.clan_tag)}]** from this server? Obsolete roles will be queued for cleanup.`);
      components.push(row(button(s, "remove", "Confirm removal", ButtonStyle.Danger), button(s, "draft", "Keep clan")));
    } else {
      components.push(row(button(s, "basics", "Tag / sync interval", ButtonStyle.Primary), button(s, "roles", "Roles"),
        button(s, "logs", "Logging"), button(s, "delete", "Delete", ButtonStyle.Danger).setDisabled(!s.tag)));
      components.push(navigation("clans"));
    }
  }
  return { content: null, embeds: [embed], components, allowedMentions: { parse: [] as never[] } };
}
