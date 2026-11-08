import { escapeMarkdown } from "discord.js";

export const shortText = (value: string, length = 100) => value.length > length ? value.slice(0, length - 1) + "…" : value;
export const label = (value: string) => escapeMarkdown(shortText(value, 80)).replace(/[\r\n]/g, " ");
export const profileLink = (id: string, name = id) => `[${label(name)}](https://openfront.io/player/${encodeURIComponent(id)})`;
