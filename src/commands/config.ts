import { randomUUID } from "node:crypto";
import {
  ActionRowBuilder, ChannelType,
  ChatInputCommandInteraction, Interaction, InteractionContextType, ModalBuilder,
  PermissionFlagsBits, SlashCommandBuilder, TextInputBuilder, TextInputStyle,
} from "discord.js";
import { db } from "../db.js";
import { hasConfigAccess, requireClanAccess, requireConfigAccess } from "../access.js";
import { OpenFrontApiError } from "../api.js";
import { ClanDraft, clanDraft, configSnapshot, newClanDraft, normalizeClanTag, validateClanDraft } from "../setupConfig.js";
import { CommandError, privateReply, throttle } from "./support.js";
import { buildCoverageReport, buildDoctorEmbeds, reportSettingsGuard } from "../reporting.js";
import { commandErrorMessage } from "./errorMessages.js";
import { HistorySettings } from "../historyStore.js";
import { affectedRoleMemberIds, clanRoleMappingsChanged } from "../roles.js";
import { ExpiringSessions } from "../expiringSessions.js";
import type { ClanSyncService } from "../clanSync.js";
import { runClanAutosync } from "./clanAutosync.js";

import { prefix, clanRoles, clanEditId, type Session, type Screen, type ConfigViewData } from "./configTypes.js";
import { renderConfig } from "./configViews.js";

const sessions = new ExpiringSessions<Session>(200, session => session.expires);
const lifetime = 10 * 60_000;

export const configCommand = {
  data: new SlashCommandBuilder().setName("config").setDescription("Open server configuration (Manage Server permission or config role)")
    .setContexts(InteractionContextType.Guild),
  async execute(i: ChatInputCommandInteraction) {
    if (!i.inCachedGuild()) throw new CommandError("Open /config in a server where the bot is installed.");
    const started = Date.now();
    let stage = "acknowledgement", sessionId: string | undefined;
    try {
      await i.deferReply(privateReply);
      stage = "access";
      const allowed = await hasConfigAccess(i.guild, i.user.id);
      if (!allowed) throw new CommandError("You need Manage Server permission or the configured config role to open this menu.");
      stage = "session";
      const { guild_id: _guild, revision: historyRevision, ...historyDraft } = db.history.getSettings(i.guildId);
      const s: Session = { id: randomUUID(), user: i.user.id, guild: i.guildId, expires: Date.now() + lifetime,
        page: 0, screen: "home", draft: null, tag: null, snapshot: "null", accessRevision: db.getGuildSettings(i.guildId)?.revision ?? 0,
        debugRevision: db.getDebugSettings(i.guildId)?.revision ?? 0, historyDraft, historyRevision };
      sessions.set(s.id, s); sessionId = s.id;
      stage = "redraw";
      await i.editReply(render(s, allowed));
    } catch (error) {
      if (sessionId) sessions.delete(sessionId);
      if (error instanceof CommandError) throw error;
      logConfigFailure(i, "open", stage, error, started, false);
      // The central listener may log unexpected errors verbatim. Forward only a
      // controlled error, keeping Discord request bodies and tokens inside here.
      let message = "An unexpected error occurred. Please try again later.";
      try { message = commandErrorMessage(error, i.guildId); } catch { /* retain safe fallback */ }
      throw new CommandError(message);
    }
  },
};

function render(s: Session, allowed: boolean, notice = "") {
  let data: ConfigViewData;
  if (!allowed || s.screen === "home") {
    data = { kind: "home", configCount: db.getGuildConfigs(s.guild).length, jobs: db.getQueueSummary(s.guild) };
  } else if (s.screen === "clans") {
    const configs = db.getGuildConfigs(s.guild);
    s.page = Math.max(0, Math.min(s.page, Math.max(1, Math.ceil(configs.length / 25)) - 1));
    data = { kind: "clans", configs };
  } else if (s.screen === "access_page") {
    data = { kind: "access_page", settings: db.getGuildSettings(s.guild), debug: db.getDebugSettings(s.guild) };
  } else if (s.screen === "diagnostics") {
    data = { kind: "diagnostics", debug: db.getDebugSettings(s.guild) };
  } else data = { kind: "editor" };
  return renderConfig(s, data, allowed, notice);
}

export async function handleConfigInteraction(i: Interaction, sync?: ClanSyncService): Promise<boolean> {
  if (!(i.isMessageComponent() || i.isModalSubmit()) || !i.customId.startsWith(prefix)) return false;
  let locked: Session | undefined;
  let stage = "session";
  let committed = false;
  const started = Date.now();
  const [id, action, clanTarget] = i.customId.slice(prefix.length).split(":");
  try {
    if (!i.inCachedGuild()) throw new CommandError("This menu is only available in its original server.");
    const stored = sessions.get(id);
    if (!stored || stored.expires <= Date.now()) { sessions.delete(id); throw new CommandError("This menu expired. Open /config again."); }
    if (stored.user !== i.user.id || stored.guild !== i.guildId) throw new CommandError("Open your own /config menu to change settings.");
    if (stored.busy) throw new CommandError("A change is still running in this menu. Wait for it to finish.");
    stored.busy = true;
    locked = stored;
    const s: Session = { ...stored, draft: stored.draft ? { ...stored.draft } : null, historyDraft: { ...stored.historyDraft } };
    // Publish drafts only after Discord accepts the redraw. Durable writes must
    // retain their new snapshot/revision even if the subsequent redraw fails.
    const commit = () => { Object.assign(stored, s); committed = true; };
    const redraw = async (notice = "", allowed = true) => {
      stage = "redraw";
      ensureLive(stored);
      await i.editReply(render(s, allowed, notice));
      Object.assign(stored, s);
    };
    if (action === "close") {
      stage = "acknowledgement";
      sessions.delete(s.id);
      if (i.isMessageComponent()) await i.update({ content: "Configuration menu closed.", embeds: [], components: [] });
      return true;
    }
    if (action === "autosync" && i.isButton() && s.screen === "clans") {
      const role = db.getGuildSettings(i.guildId)?.manager_role_id;
      if (!role || !i.member.roles.cache.has(role)) throw new CommandError("You need this server's config role to run Auto sync.");
      const modal = new ModalBuilder().setCustomId(`${prefix}${s.id}:autosync_submit`).setTitle("Auto sync linked members");
      for (const [key, label] of [["include", "Whitelist (blank = all discovered clans)"], ["exclude", "Blacklist (optional)"]]) {
        modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder()
          .setCustomId(key).setLabel(label).setStyle(TextInputStyle.Short).setMaxLength(150).setRequired(false)
          .setPlaceholder("Tags separated by commas or spaces")));
      }
      stage = "acknowledgement";
      await i.showModal(modal); return true;
    }
    if (action === "basics" && i.isButton() && s.draft) {
      const role = db.getGuildSettings(i.guildId)?.manager_role_id;
      if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !(role && i.member.roles.cache.has(role))) throw new CommandError("You need Manage Server permission or the config role.");
      // Opening a form changes no persistent state. Submission refreshes permissions.
      const modal = new ModalBuilder().setCustomId(clanEditId(s, "details")).setTitle("Clan settings");
      if (!s.tag) {
        const tag = new TextInputBuilder().setCustomId("tag").setLabel("OpenFront clan tag (2–5 letters or numbers)")
          .setStyle(TextInputStyle.Short).setMinLength(2).setMaxLength(5);
        if (s.draft.clan_tag) tag.setValue(s.draft.clan_tag);
        modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(tag));
      }
      modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId("interval")
        .setLabel("Sync interval in minutes (2–1440)").setStyle(TextInputStyle.Short).setValue(String(s.draft.sync_interval_mins)).setMaxLength(4)));
      stage = "acknowledgement";
      await i.showModal(modal); return true;
    }
    if (action === "history_timing" && i.isButton() && s.screen === "history") {
      const role = db.getGuildSettings(i.guildId)?.manager_role_id;
      if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !(role && i.member.roles.cache.has(role))) throw new CommandError("You need Manage Server permission or the config role.");
      const h = s.historyDraft;
      const modal = new ModalBuilder().setCustomId(`${prefix}${s.id}:history_details`).setTitle("History collection and recap timing");
      for (const [key, title, value] of [["poll", "Collection interval minutes (5–1440)", h.poll_minutes], ["retention", "Retention days (14–365)", h.retention_days],
        ["day", "Weekly day (0 Sunday through 6 Saturday)", h.weekly_day], ["hour", "Weekly hour (0–23)", h.weekly_hour], ["timezone", "Time zone (e.g. America/Bahia or UTC)", h.timezone]] as const) {
        modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId(key).setLabel(title).setStyle(TextInputStyle.Short).setValue(String(value)).setMaxLength(64)));
      }
      stage = "acknowledgement";
      await i.showModal(modal); return true;
    }
    // A modal must be shown as the initial response; all other actions can defer immediately.
    if (action !== "basics" && action !== "history_timing") {
      stage = "acknowledgement";
      if (i.isMessageComponent() || i.isModalSubmit() && i.isFromMessage()) await i.deferUpdate();
      else throw new CommandError("Open the configuration menu again.");
    }
    stage = "access";
    const allowed = await hasConfigAccess(i.guild, i.user.id);
    if (!allowed) throw new CommandError("You no longer have Manage Server permission or the config role. A server manager can recover access with /config.");
    ensureLive(stored);
    stage = "action";
    let notice = "";
    const roleField = clanRoles.find(([field]) => field === action)?.[0];
    if ((roleField || action === "details" || action === "log_channel_id") && (!s.draft || clanTarget !== (s.tag ?? "new"))) {
      throw new CommandError("The selected clan changed. Reopen its settings before editing.");
    }
    const saveClan = async (draft: ClanDraft) => {
      const readCurrent = () => {
        const current = db.getGuildClanConfig(i.guildId, draft.clan_tag);
        if (configSnapshot(current) !== s.snapshot) throw new CommandError("This clan changed in another session. Reopen it before saving.");
        return current;
      };
      const old = readCurrent();
      const next = { ...draft, guild_id: i.guildId, last_sync_at: null };
      const snapshot = configSnapshot(next);
      if (snapshot === s.snapshot) return "Settings are already saved.";
      const errors = await validateClanDraft(i.guild, draft);
      if (errors.length) throw new CommandError(errors.join("\n"));
      const all = clanRoleMappingsChanged(old, draft) ? await i.guild.members.fetch() : null;
      await requireConfigAccess(i.guild, i.user.id);
      ensureLive(stored);
      readCurrent();
      const affected = all ? affectedRoleMemberIds(all.values(), db.getEffectiveLinks(i.guildId), old) : [];
      db.setGuildClanConfig(next, affected);
      if (!s.tag) s.screen = "draft";
      s.tag = draft.clan_tag;
      s.snapshot = snapshot;
      commit();
      return affected.length ? "Saved. Role reconciliation is queued." : "Saved.";
    };
    if (action === "autosync_submit" && i.isModalSubmit() && s.screen === "clans" && sync) {
      const authorize = async () => {
        ensureLive(stored);
        await requireClanAccess(i.guild, i.user.id);
        ensureLive(stored);
      };
      const summary = await runClanAutosync(i.guild, i.fields.getTextInputValue("include"), i.fields.getTextInputValue("exclude"), sync, authorize);
      await authorize();
      await redraw(summary);
      return true;
    } else if (action === "debug_access" && i.isRoleSelectMenu()) {
      const selected = i.values[0] ?? null;
      if (selected) {
        const role = await i.guild.roles.fetch(selected);
        if (!role || role.id === i.guildId || role.managed) throw new CommandError("Choose a normal server role other than @everyone.");
      }
      await requireConfigAccess(i.guild, i.user.id);
      ensureLive(stored);
      const saved = db.setDebugRole(i.guildId, selected, s.debugRevision);
      s.debugRevision = saved.revision;
      s.screen = "access_page";
      commit();
      await redraw(selected ? "Debug role saved." : "Debug command disabled.");
      return true;
    }
    if (action === "access" && i.isRoleSelectMenu()) {
      const role = await i.guild.roles.fetch(i.values[0]);
      if (!role || role.id === i.guildId || role.managed) throw new CommandError("Choose a normal server role other than @everyone.");
      await requireConfigAccess(i.guild, i.user.id);
      ensureLive(stored);
      const saved = db.setManagerRole(i.guildId, role.id, s.accessRevision);
      s.accessRevision = saved.revision;
      s.screen = "access_page";
      commit();
      await redraw("Config role saved.", await hasConfigAccess(i.guild, i.user.id));
      return true;
    }
    if (action === "clan" && i.isStringSelectMenu()) {
      const c = db.getGuildClanConfig(i.guildId, i.values[0]);
      if (!c) throw new CommandError("That clan was removed. Open the menu again.");
      s.draft = clanDraft(c); s.tag = c.clan_tag; s.snapshot = configSnapshot(c); s.screen = "draft";
    } else if (action === "history") {
      const { guild_id: _guild, revision, ...draft } = db.history.getSettings(i.guildId);
      s.historyDraft = draft; s.historyRevision = revision; s.screen = "history"; s.historyDirty = false;
    } else if (action === "history_details" && i.isModalSubmit() && s.screen === "history") {
      s.historyDirty = true;
      const h = s.historyDraft;
      h.poll_minutes = Number(i.fields.getTextInputValue("poll")); h.retention_days = Number(i.fields.getTextInputValue("retention"));
      h.weekly_day = Number(i.fields.getTextInputValue("day")); h.weekly_hour = Number(i.fields.getTextInputValue("hour"));
      h.timezone = i.fields.getTextInputValue("timezone").trim();
    } else if (action === "history_channel" && i.isChannelSelectMenu() && s.screen === "history") {
      s.historyDirty = true;
      s.historyDraft.channel_id = i.values[0] ?? null;
      notice = s.historyDraft.channel_id ? "Recap channel selected (unsaved). Choose Save to apply." : "Recap channel cleared (unsaved); weekly recap disabled. Choose Save to apply.";
      if (!s.historyDraft.channel_id) s.historyDraft.weekly_enabled = 0;
    } else if (["history_clans", "history_players", "history_collect", "history_weekly"].includes(action) && s.screen === "history") {
      s.historyDirty = true;
      const fields = { history_clans: "clan_history_enabled", history_players: "player_history_enabled", history_collect: "collection_enabled", history_weekly: "weekly_enabled" } as const;
      const field = fields[action as keyof typeof fields];
      s.historyDraft[field] = s.historyDraft[field] ? 0 : 1;
      if (field === "weekly_enabled" && s.historyDraft.weekly_enabled) s.historyDraft.collection_enabled = 1;
      if (field === "collection_enabled" && !s.historyDraft.collection_enabled) s.historyDraft.weekly_enabled = 0;
    } else if (action === "history_save" && s.screen === "history") {
      const h = { ...s.historyDraft };
      if (h.channel_id) {
        const channel = await i.guild.channels.fetch(h.channel_id), me = await i.guild.members.fetchMe();
        if (!channel || channel.type !== ChannelType.GuildText || !channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory])) {
          throw new CommandError("Choose a text channel where the bot can view, send, embed links and read message history for recap delivery.");
        }
      }
      await requireConfigAccess(i.guild, i.user.id); ensureLive(stored);
      let saved: HistorySettings;
      try { saved = db.history.saveSettings(i.guildId, h, s.historyRevision); }
      catch (error) {
        const message = error instanceof Error ? error.message : "Could not save history settings.";
        if (/History toggles|Poll interval|Retention|Weekly day|Weekly hour|IANA timezone|Weekly recaps|server text channel|History settings changed/.test(message)) throw new CommandError(message);
        throw error;
      }
      s.historyRevision = saved.revision; s.historyDirty = false;
      commit();
      await redraw("History settings saved. Automatic collection and recaps use these settings."); return true;
    } else if (action === "new") {
      s.draft = newClanDraft(); s.tag = null; s.snapshot = "null"; s.screen = "draft";
    } else if (["home", "clans", "access_page", "diagnostics", "cancel", "history_cancel"].includes(action)) {
      s.screen = action === "cancel" ? "clans" : action === "history_cancel" ? "home" : action as Screen;
      s.draft = null;
    }
    else if (action === "previous") { s.screen = "clans"; s.page = Math.max(0, s.page - 1); }
    else if (action === "next") { s.screen = "clans"; s.page++; }
    else if (["roles", "logs", "draft"].includes(action)) s.screen = action as Screen;
    else if (action === "delete" && s.tag) s.screen = "confirm";
    else if (action === "details" && i.isModalSubmit() && s.draft) {
      if (!s.tag) s.draft.clan_tag = normalizeClanTag(i.fields.getTextInputValue("tag"));
      s.draft.sync_interval_mins = Number(i.fields.getTextInputValue("interval"));
      s.screen = "draft";
      if (s.tag) notice = await saveClan(s.draft);
    } else if (i.isRoleSelectMenu() && s.draft && roleField) {
      if (roleField === "member_role_id") s.draft.member_role_id = i.values[0] ?? "";
      else s.draft[roleField] = i.values[0] ?? null;
      if (s.tag) notice = await saveClan(s.draft);
    } else if (action === "log_channel_id" && i.isChannelSelectMenu() && s.draft) {
      s.draft.log_channel_id = i.values[0] ?? null;
      if (s.tag) notice = await saveClan(s.draft);
    } else if (action === "save" && i.isButton() && s.draft) {
      notice = await saveClan(s.draft);
    } else if (action === "remove" && s.tag && s.screen === "confirm") {
      const current = db.getGuildClanConfig(i.guildId, s.tag);
      if (!current || configSnapshot(current) !== s.snapshot) throw new CommandError("This clan changed in another session. Reopen it before removing it.");
      const all = await i.guild.members.fetch();
      await requireConfigAccess(i.guild, i.user.id);
      ensureLive(stored);
      if (configSnapshot(db.getGuildClanConfig(i.guildId, s.tag)) !== s.snapshot) throw new CommandError("The configuration changed. Reopen the menu.");
      const affected = affectedRoleMemberIds(all.values(), db.getEffectiveLinks(i.guildId), current);
      db.deleteGuildClanConfig(i.guildId, s.tag, affected);
      s.draft = null; s.tag = null; s.screen = "clans";
      commit();
      await redraw("Clan removed. Obsolete roles are queued for cleanup."); return true;
    } else if (action === "doctor" || action === "coverage") {
      throttle(`${action}:${i.guildId}`, 15_000);
      const currentSettings = reportSettingsGuard(i.guildId);
      const configs = db.getGuildConfigs(i.guildId);
      const coverage = action === "coverage" ? await buildCoverageReport(i.guild, configs) : null;
      const embeds = coverage?.embeds ?? await buildDoctorEmbeds(i.guild, configs, { accessRoleId: db.getGuildSettings(i.guildId)?.manager_role_id, jobs: db.getQueueSummary(i.guildId) });
      await requireConfigAccess(i.guild, i.user.id);
      ensureLive(stored);
      currentSettings();
      coverage?.assertCurrent();
      await i.followUp({ embeds, ...privateReply, allowedMentions: { parse: [] } }); return true;
    } else throw new CommandError("That menu action is no longer available. Reopen /config.");
    await redraw(notice);
  } catch (error) {
    const expected = error instanceof CommandError || error instanceof OpenFrontApiError || error instanceof Error && /^(The (access role|debug role)|Debug settings) changed in another session\./.test(error.message);
    if (!expected) logConfigFailure(i, action, stage, error, started, committed);
    let content = "An unexpected error occurred. Please try again later.";
    if (committed) content = "Settings saved, but the menu could not refresh. Reopen /config to review the saved settings.";
    else { try { content = commandErrorMessage(error, i.guildId); } catch { /* retain safe fallback */ } }
    try {
      if (i.deferred || i.replied) await i.followUp({ content, ...privateReply, allowedMentions: { parse: [] } });
      else await i.reply({ content, ...privateReply, allowedMentions: { parse: [] } });
    } catch (recoveryError) { logConfigFailure(i, action, "recovery", recoveryError, started, committed); }
  } finally { if (locked) locked.busy = false; }
  return true;
}

function ensureLive(s: Session) {
  if (sessions.get(s.id) !== s || s.expires <= Date.now()) throw new CommandError("This menu expired. Open /config again.");
}

const diagnosticActions = new Set(["open", "clans", "access_page", "diagnostics", "home", "cancel", "history_cancel", "close", "access", "debug_access", "clan", "new", "previous", "next", "autosync", "autosync_submit",
  "draft", "roles", "logs", "basics", "details", "delete", "remove", "save", "member_role_id", "officer_role_id", "leader_role_id", "join_role_id", "log_channel_id",
  "history", "history_timing", "history_details", "history_channel", "history_clans", "history_players", "history_collect", "history_weekly", "history_save", "doctor", "coverage"]);

/** Discord errors can carry request bodies and webhook tokens. Never log the error object. */
function logConfigFailure(i: Interaction, action: string, stage: string, error: unknown, started: number, committed: boolean) {
  const value = error && typeof error === "object" ? error as { code?: unknown; name?: unknown } : {};
  const code = typeof value.code === "number" && Number.isSafeInteger(value.code) ? value.code : undefined;
  const name = ["Error", "TypeError", "RangeError", "DiscordAPIError", "HTTPError", "AbortError"].includes(String(value.name)) ? String(value.name) : "Error";
  const now = Date.now();
  console.warn("[Config] Interaction failure", {
    action: diagnosticActions.has(action) ? action : "unknown", stage, code, name,
    elapsedMs: Math.max(0, now - started),
    interactionAgeMs: Number.isFinite(i.createdTimestamp) ? Math.max(0, now - i.createdTimestamp) : null,
    deferred: "deferred" in i && i.deferred, replied: "replied" in i && i.replied, committed,
  });
}
