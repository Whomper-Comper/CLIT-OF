import type { AutocompleteInteraction, Interaction, ChatInputCommandInteraction, SlashCommandBuilder } from "discord.js";
import type { ClanSyncService } from "../clanSync.js";
import { linkCommand } from "./link.js";
import { unlinkCommand } from "./unlink.js";
import { whoisCommand } from "./whois.js";
import { statsCommand } from "./stats.js";
import { clanCommand } from "./clan.js";
import { configCommand } from "./config.js";
import { debugCommand } from "./debug.js";
import { diceCommand } from "./dice.js";
import { availabilityCommand } from "./availability.js";
import { eventCommand } from "./event.js";
import { onboardingCommand } from "./onboarding.js";
import { duelCommand } from './duel.js';

interface BotCommand {
  data: Pick<SlashCommandBuilder, "name" | "toJSON">;
  execute(interaction: ChatInputCommandInteraction, sync: ClanSyncService): Promise<void>;
  handleInteraction?(interaction: Interaction): Promise<boolean>;
  autocomplete?(interaction: AutocompleteInteraction): Promise<void>;
}
interface CommunityCommand extends BotCommand {
  handleInteraction(interaction: Interaction): Promise<boolean>;
}
interface CommunityCommandEntry { command: CommunityCommand; communityOrder: number }
type CommandEntry = CommunityCommandEntry | { command: BotCommand; communityOrder?: never };

// Slash registration order and component precedence are deliberately independent.
const registry: CommandEntry[] = [
  { command: linkCommand }, { command: unlinkCommand }, { command: whoisCommand },
  { command: statsCommand }, { command: clanCommand }, { command: configCommand },
  { command: debugCommand }, { command: diceCommand },
  { command: availabilityCommand, communityOrder: 2 },
  { command: eventCommand, communityOrder: 1 },
  { command: onboardingCommand, communityOrder: 3 },
  { command: duelCommand, communityOrder: 7 },
];
// /wheel, /milestones, /bingo and /lobby are disabled so the bot focuses on identity linking.
// Their modules and saved data remain; see disabledFeatures.ts for stale-control replies.
export const commands = registry.map(entry => entry.command);
export const commandsByName = new Map(commands.map(command => [command.data.name, command]));
export const communityCommands = registry.filter((entry): entry is CommunityCommandEntry => entry.communityOrder !== undefined)
  .sort((a, b) => a.communityOrder - b.communityOrder).map(entry => entry.command);
