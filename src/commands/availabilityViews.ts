import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder } from "discord.js";
import type { MemberAvailability } from "../community/availability.js";
import { label } from "./formatting.js";

export const DAYS=["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
export const clock=(minute:number)=>`${String(Math.floor(minute/60)).padStart(2,"0")}:${String(minute%60).padStart(2,"0")}`;

/** Page and selection have already been normalized by the controller. */
export function renderAvailability(sessionId: string, editable: boolean,
  data: Readonly<{ page: number; selected: string | null }>, member: MemberAvailability | null) {
  const windows = member?.windows ?? [], pages = Math.max(1, Math.ceil(windows.length / 7));
  const visible = windows.slice(data.page * 7, data.page * 7 + 7);
  const description=visible.map(window=>`**${DAYS[window.weekday]}** ${clock(window.startMinute)}–${clock(window.endMinute)}${window.endMinute<window.startMinute?" (next day)":""}\nWindow: \`${window.id}\``).join("\n\n");
  const embed=new EmbedBuilder().setColor(0x5865f2).setTitle("Weekly availability")
    .setDescription(description||"No weekly windows saved. Use /availability action:set to add one.")
    .setFooter({text:`${member?label(member.timezone):"Timezone not set"} · Page ${data.page+1}/${pages} · Private menu expires in 10 minutes`});
  const components:(ActionRowBuilder<ButtonBuilder>|ActionRowBuilder<StringSelectMenuBuilder>)[]=[];
  if (editable && visible.length) components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`availability:${sessionId}:select`).setPlaceholder("Choose a window to edit or delete")
    .addOptions(visible.map(window=>({label:`${DAYS[window.weekday]} ${clock(window.startMinute)}–${clock(window.endMinute)}`,value:window.id,default:window.id===data.selected})))));
  const buttons=new ActionRowBuilder<ButtonBuilder>();
  for (const [action,text,disabled] of [["previous","Previous",data.page===0],["next","Next",data.page>=pages-1],
    ...(editable?[["edit","Edit window",!data.selected],["delete","Delete window",!data.selected]]:[])] as [string,string,boolean][]) {
    buttons.addComponents(new ButtonBuilder().setCustomId(`availability:${sessionId}:${action}`).setLabel(text)
      .setStyle(action==="delete"?ButtonStyle.Danger:ButtonStyle.Secondary).setDisabled(disabled));
  }
  components.push(buttons);
  return {embeds:[embed],components,allowedMentions:{parse:[] as never[]}};
}
