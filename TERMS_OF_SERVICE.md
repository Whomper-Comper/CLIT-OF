# Terms of Service

**Effective Date:** December 1, 2026  
**Application:** OpenFront Discord Clan & Identity Bot (**CLIT-OF**)  
**Repository:** <https://github.com/Whomper-Comper/CLIT-OF>

By inviting, configuring, or interacting with **OpenFront Discord Clan & Identity Bot (CLIT-OF)** ("the Bot"), you agree to these Terms of Service ("Terms"). If you do not agree, do not use the Bot and remove it from any Discord server you manage.

## 1. Independent Community Project

CLIT-OF is an independent community-maintained Discord bot built for OpenFront players and clans. It is not affiliated with, endorsed by, or an official product of **Discord Inc.** or **OpenFront.io**. Your use of the Bot remains subject to [Discord's Terms of Service](https://discord.com/terms), [Discord's Community Guidelines](https://discord.com/guidelines), and any applicable OpenFront terms and rules.

## 2. Eligibility

To use the Bot, you must meet the minimum age required to use Discord in your jurisdiction and comply with Discord's Terms of Service. To invite or configure the Bot in a Discord server, you must hold the required server permissions (such as **Manage Server**).

## 3. Description of the Service

The Bot provides slash-command and interactive features including:

- Linking Discord accounts with OpenFront accounts (verified bot-wide links via `/link` and server-local staff approvals via `/clan`).
- Synchronizing OpenFront clan roles and membership ranks with Discord server roles.
- Displaying player profiles, statistics, lifetime buildings, match history, and observed Elo charts (`/whois`, `/stats`).
- Optional server-configured match/Elo history collection and scheduled weekly clan recaps.
- Community coordination tools: weekly availability (`/availability`), team events and opt-in reminders (`/event`), newcomer onboarding (`/onboarding`), consent-based D6 duels (`/duel`), and dice rolls (`/dice`).
- Server configuration and diagnostics (`/config`, `/clan`, `/debug`).

Certain legacy or optional modules (`/bingo`, `/wheel`, `/milestones`, `/lobby`) are currently disabled in this distribution and are not active commands.

## 4. Acceptable Use

You agree **not** to:

1. **Impersonate others or submit unauthorized credentials:** Only verify OpenFront accounts that you legitimately own. Never submit another person's OpenFront Identity Token or attempt to claim another user's account.
2. **Abuse or overload the Bot:** Do not spam commands, attempt to circumvent per-user cooldowns, API admission limits, or role-write pacing, or run automated scraping against the Bot.
3. **Bypass access controls:** Do not attempt to gain unauthorized access to configuration, manager-only `/clan` actions, or `/debug` exports, or exploit bugs in Discord interactions or database state.
4. **Misuse exported or displayed data:** Server managers and debug-role holders who receive roster reports or link exports must handle that information responsibly and in accordance with their server rules and applicable law.
5. **Violate Discord or OpenFront rules:** Do not use the Bot for harassment, spam, malicious automation, or any unlawful activity.

## 5. Server Administrator Responsibilities

Server administrators and appointed managers/officers are responsible for:

- Configuring accurate clan role mappings, access roles, debug roles, and log/recap channels.
- Ensuring the Bot has only the permissions it needs to operate in their server.
- Properly reviewing any server-only manual link approvals (`/clan action:link`) and respecting user unlink requests.
- Disabling optional history collection or weekly recaps if not desired for their community.

## 6. Availability, Accuracy, and Disclaimers

The Bot is provided on an **"AS IS"** and **"AS AVAILABLE"** basis, without warranties of any kind, express or implied. In particular:

- **Upstream dependencies:** Functionality depends on Discord's API/Gateway and the configured OpenFront API (defaulting to `https://api.openfront.io`). Outages, rate limits, Cloudflare/network restrictions, or upstream API changes may degrade or interrupt features.
- **Data boundaries:** Filtered statistics, match history, and Elo graphs reflect bounded queries and observations actually collected by the Bot; they are informational summaries and are not official tournament or anti-cheat records.
- **No guarantee of uptime or persistence:** While the Bot implements paced role queues, pre-migration snapshots, and graceful shutdowns, the operator does not guarantee uninterrupted availability or permanent retention of data.

## 7. Limitation of Liability

To the maximum extent permitted by applicable law, the Bot's maintainers, contributors, and operators are not liable for any direct, indirect, incidental, consequential, or special damages, loss of data, server misconfiguration, unintended role changes, or service interruptions resulting from your use of or inability to use the Bot.

## 8. Suspension and Termination

- **By you:** You may stop using the Bot at any time and remove your linked OpenFront identity across all servers using `/unlink`. Server administrators may remove the Bot from their Discord server at any time.
- **By the operator:** The Bot operator reserves the right to restrict, suspend, or terminate access for any user or Discord server that abuses the Bot, violates these Terms or Discord's Terms of Service, or poses an operational or security risk.

## 9. Open Source and Self-Hosted Instances

This codebase is open source under the MIT License (see `package.json`). If you interact with a third-party or self-hosted instance of CLIT-OF operated by someone else, that operator is responsible for hosting, configuration, and compliance with these Terms or their own published terms.

## 10. Changes and Contact

These Terms may be updated from time to time; the latest version in the repository reflects the current Terms, and continued use of the Bot after updates constitutes acceptance.

For questions, bug reports, or policy inquiries regarding this project, please open an issue at <https://github.com/Whomper-Comper/CLIT-OF/issues> (or contact the operator of the specific hosted Bot instance you are using).
