# Privacy Policy

**Effective Date:** December 1, 2026  
**Application:** OpenFront Discord Clan & Identity Bot (**CLIT-OF**)  
**Repository:** <https://github.com/Whomper-Comper/CLIT-OF>

This Privacy Policy explains what information **OpenFront Discord Clan & Identity Bot (CLIT-OF)** ("the Bot") accesses, stores, uses, and deletes when you interact with it on Discord.

## 1. Summary of Principles

- **Minimal Discord intents:** The Bot requests only Discord's `Guilds` and `GuildMembers` (Server Members) Gateway intents. It does **not** request `MessageContent` or `GuildPresences` intents and does **not** read or log ordinary channel chat messages.
- **No stored Identity Tokens:** When you verify with `/link token:<token>`, the Bot sends your OpenFront Identity Token directly to the OpenFront validation endpoint to verify ownership, retrieves your public OpenFront ID, and **discards the token without saving it**.
- **No sale or AI training:** The Bot does **not** sell, rent, trade, or share your data with advertisers or data brokers, and does **not** use Discord or OpenFront data to train AI or machine-learning models.

## 2. Information We Collect and Store

Depending on the commands you run and the features enabled by a server's administrators, the Bot stores the following data in its local SQLite database:

### A. Account Links and Audit Logs

- **Verified bot-wide links (`linked_users`):** Your Discord user ID, OpenFront public ID, OpenFront username, verification timestamp, and verification method (`identity_token` or `profile_discord`).
- **Server-only links (`guild_links`):** Server (guild) ID, Discord user ID, OpenFront public ID, OpenFront username, link timestamp, and `admin_manual` approval method.
- **Link audit log (`link_audit`) and legacy quarantine (`legacy_manual_links`):** Audit records containing nullable server ID, actor Discord ID, subject Discord ID, action type, previous/new OpenFront IDs, and timestamp; plus legacy migrated manual links quarantined prior to guild-scoped approvals.

### B. Server Configuration and Role Synchronization

- **Server settings (`guild_settings`, `guild_debug_settings`):** Server ID, configured manager role ID, optional debug role ID, settings revision numbers, and debug output flags (`verbose_errors`, `ephemeral_replies`).
- **Clan role mappings (`guild_clan_configs`):** Server ID, OpenFront clan tag, mapped Discord role IDs (member, officer, leader, approval/join), optional log channel ID, sync interval, and last sync timestamp.
- **Role reconciliation queue (`role_jobs`):** Server ID, Discord user ID, pending obsolete/managed Discord role IDs, job version UUID, priority, attempt count, retry timestamp, and bounded error text.

### C. Optional Match History, Elo Observations, and Weekly Recaps

When server managers enable collection (disabled by default; clan/player history reading toggles default on while automatic collection and weekly recap posting default off):

- **History settings & delivery state (`history_settings`, `history_weekly_deliveries`, `history_meta`):** Server ID, feature toggles, poll interval, retention window (14–365 days, default 90 days), recap channel ID, timezone/schedule, delivery message IDs/nonces, and sync checkpoints.
- **Collected match records & coverage (`history_clan_matches`, `history_player_matches`, `history_coverage`):** Server ID, clan tag, OpenFront public ID, associated Discord user ID, game ID, start timestamp, and public OpenFront session JSON payloads.
- **Observed ranked Elo (`history_observed_elo`):** Server ID, OpenFront public ID, optional associated Discord user ID, ranked ladder (`1v1`, `2v2`, `ffa`), hourly bucket, observation timestamp, and public Elo rating.
- **Account deletion tombstones (`history_deleted_players`):** OpenFront public IDs and deletion timestamps synced from OpenFront's recently-deleted feed so deleted accounts are not re-collected or observed.

### D. Community Coordination Features

- **Availability (`community_availability`, `community_availability_changes`):** Server ID, Discord user ID, your chosen IANA timezone, saved weekly availability windows, revision number, and update timestamp.
- **Team events (`community_events`, `community_event_signups`, `community_event_reminder_parts`):** Server ID, channel/message IDs, event title/description/squads/timestamps, creator/participant Discord user IDs, signup status (confirmed/reserve/squad), and opt-in reminder preferences.
- **Onboarding (`community_onboarding`):** Server ID, Discord user ID, clan tag, enrollment/completion timestamps, linked OpenFront public ID, and internal invalidation token.
- **Consent-based duels (`community_duels`, `community_duel_participants`, `community_duel_cooldowns`, `community_duel_closures`):** Server/channel/message IDs, challenger and opponent Discord user IDs, saved D6 rolls, timestamps, and 30-second challenger cooldown state.
- **Delivery diagnostics (`community_settings`, `community_deliveries`, `community_guild_work`):** Server ID, channel/message IDs, delivery status, retry counts, and bounded diagnostic messages.
- **Disabled feature tables:** Schema tables for disabled modules (`/bingo`, `/wheel`, `/milestones`, `/lobby`) remain in the database schema, though those commands and background workers are disabled and do not run. Any historical rows remain subject to the same unlink, departure, deletion-feed, and guild-removal cleanup hooks.

### E. Transient In-Memory Data and Logs

- **Interactive sessions & caches:** Configuration menus, statistics pagination, `/whois` clan paging, and community menus are held in bounded in-memory registries for up to **10 minutes**. Public OpenFront API responses are cached in memory for **15 seconds** (up to 500 entries).
- **Process logs:** Runtime console/PM2 logs record startup readiness, connection status, and unexpected error diagnostics without bot tokens, OpenFront Identity Tokens, or raw user link exports.

## 3. Why We Need Server Members Intent (`GuildMembers`)

Discord's privileged **Server Members** intent is required strictly to:

- Synchronize clan roles when members join a server (`GuildMemberAdd`) or receive an approval role (`GuildMemberUpdate`).
- Purge server-scoped player history, Elo associations, and community records when a member leaves a server (`GuildMemberRemove`).
- Fetch current human server members for `/clan` synchronization, coverage/pending/roster reports, history/weekly recap eligibility, and authorized `/debug` member exports.

## 4. How Information Is Used and Disclosed

Stored and fetched data is used solely to operate the Bot's features:

- **External APIs:** The Bot communicates only with **Discord's API/Gateway** and the configured **OpenFront API** (`OPENFRONT_API_BASE`, defaulting to `https://api.openfront.io`).
- **Reply visibility:** `/link`, `/config`, `/debug`, and permission/error rejections are sent as private (ephemeral) replies visible only to the invoking user. `/whois`, `/stats`, `/dice`, `/duel`, published `/event` cards, `/availability action:suggest`, and configured clan logs/weekly recaps post in the relevant channel or DM as triggered by users or server configuration.
- **Authorized server exports:** Users holding a server's explicitly configured debug role may use `/debug action:export_links` to export a JSON list of currently linked human members in that server (Discord ID, username, display name, OpenFront ID/username, link time, scope, and method).

## 5. Data Retention and How to Delete Your Data

### Self-Service Deletion

- **Unlink everywhere (`/unlink`):** Run `/unlink` in any server or in a DM with the Bot. This immediately removes your verified bot-wide link (`linked_users`) and all of your server-only links (`guild_links`), purges your associated player match history, Elo observations, history jobs, and community identity data, logs an unlink audit entry, and queues removal of managed clan roles across servers.
- **Clear availability (`/availability action:clear`):** Immediately removes your saved availability windows in that server.
- **Leave events (`/event action:leave`):** Removes your signup from an active event.
- **Server manager controls:** Server managers can remove a member's server-local link (`/clan action:unlink`) or disable player history in `/config`, which immediately clears that server's retained player match history, coverage, jobs, and observed Elo.

### Automatic Cleanup and Retention Limits

- **Leaving a server:** When you leave a server, `GuildMemberRemove` automatically purges your player match history, Elo associations, availability, onboarding, pending duel slots, and active event signups for that server. (Your bot-wide verified `/link` remains active across other servers until you run `/unlink`.)
- **Removing the Bot from a server:** `GuildDelete` automatically purges that server's community records.
- **OpenFront account deletion:** Syncing with OpenFront's recently-deleted feed automatically tombstones deleted OpenFront IDs and purges associated player matches, jobs, coverage, Elo observations, and community records across servers.
- **Time-based retention:**
  - Collected match history and observed Elo expire per server's configured retention window (**14–365 days**, default **90 days**).
  - Finished/cancelled events and their child signups/reminders are pruned **90 days** after completion or cancellation.
  - Resolved/expired duels and completed/cancelled/failed delivery diagnostics are pruned after **30 days**.

### Retention Limits and Manual Requests

For operational integrity, the host retains up to **5 pre-migration SQLite backup snapshots** locally per database, and keeps `link_audit`, `legacy_manual_links`, `history_deleted_players` tombstones, server configuration tables, and previously sent Discord channel messages on separate lifecycles.

To request manual removal of remaining records from an operator-hosted instance (or to ask privacy questions), please open an issue at <https://github.com/Whomper-Comper/CLIT-OF/issues> or contact the operator of the specific hosted Bot instance you use.

## 6. Security

The Bot enforces role-based access controls, re-checks permissions and identity bindings after asynchronous network requests, disables automatic Discord `@everyone`/role/user mention parsing (`allowedMentions: { parse: [] }`), and restricts local database backups with restrictive filesystem permission requests (`0700`/`0600` on POSIX systems). However, no software or hosting environment can guarantee absolute security.

## 7. Children's Privacy

The Bot is not directed at children under the minimum age required by Discord in their country of residence. If you believe a user below the eligible age has linked data through the Bot, run `/unlink` on that account or contact the Bot operator for removal.

## 8. Changes to This Policy

We may update this Privacy Policy as the Bot's features or legal requirements evolve. Changes take effect when published in this repository (`https://github.com/Whomper-Comper/CLIT-OF`).
