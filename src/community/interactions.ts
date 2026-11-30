import type { Interaction } from "discord.js";
import { communityCommands } from "../commands/index.js";
import { handleDisabledFeatureInteraction } from "../commands/disabledFeatures.js";

/** Await each handler before considering the next feature, then answer stale controls of disabled features. */
export async function handleCommunityInteraction(interaction: Interaction): Promise<boolean> {
  for (const command of communityCommands) {
    if (await command.handleInteraction(interaction)) return true;
  }
  return handleDisabledFeatureInteraction(interaction);
}
