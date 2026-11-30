import { MessageFlags, type Interaction } from "discord.js";

/** Component prefixes of features removed from the registry. Their saved data is retained. */
const DISABLED_PREFIXES = ["bingo:", "bingomenu:", "wheel:", "milestones:", "lobby:"] as const;
export const DISABLED_FEATURE_MESSAGE = "This feature has been disabled. The bot now focuses on account linking, clan roles, statistics and availability.";

/** Answer old buttons/menus from disabled features privately instead of leaving Discord's generic failure. */
export async function handleDisabledFeatureInteraction(interaction: Interaction): Promise<boolean> {
  if (!("customId" in interaction) || typeof interaction.customId !== "string") return false;
  if (!DISABLED_PREFIXES.some(prefix => interaction.customId.startsWith(prefix))) return false;
  if (!interaction.isRepliable() || interaction.replied || interaction.deferred) return true;
  await interaction.reply({ content: DISABLED_FEATURE_MESSAGE, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  return true;
}
