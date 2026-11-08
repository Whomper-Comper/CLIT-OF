import type { Interaction } from "discord.js";
import { communityCommands } from "../commands/index.js";

/** Await each handler before considering the next feature. Lobby DM controls run first. */
export async function handleCommunityInteraction(interaction: Interaction): Promise<boolean> {
  for (const command of communityCommands) {
    if (await command.handleInteraction(interaction)) return true;
  }
  return false;
}
