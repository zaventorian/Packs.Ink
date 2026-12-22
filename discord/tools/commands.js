// commands.js — the slash commands, as Discord's API wants them.
// Registered by tools/register_commands.mjs (a PUT replaces the whole set, so
// a command removed here disappears from Discord on the next run).

// Installable to a server AND to a person's own account; usable in servers,
// DMs with the bot, and group DMs / other people's DMs when user-installed.
const EVERYWHERE = { integration_types: [0, 1], contexts: [0, 1, 2] };
import { CALENDAR_REGIONS } from "../src/site.generated.js";

const nameOpt = {
  type: 3, name: "name", required: true, autocomplete: true, max_length: 100,
  description: "Say it how you say it: mowgli, enchanted elsa, elsa psa 10, azurite sea box",
};
const privOpt = { type: 5, name: "private", description: "Only you see the reply" };
const rangeChoices = [
  { name: "1 month", value: "1m" }, { name: "3 months", value: "3m" },
  { name: "1 year", value: "1y" }, { name: "Everything", value: "all" },
];

export const COMMANDS = [
  {
    name: "card", type: 1, ...EVERYWHERE,
    description: "A Lorcana card, big: its picture with prices and recent changes, and how much it's played",
    options: [nameOpt, privOpt],
  },
  {
    name: "price", type: 1, ...EVERYWHERE,
    description: "The price chart and recent changes of a card, a graded slab or sealed product",
    options: [nameOpt, { type: 3, name: "range", description: "Chart range (default 3 months)", choices: rangeChoices }, privOpt],
  },
  {
    name: "events", type: 1, ...EVERYWHERE,
    description: "Upcoming Lorcana events: DLCs, CCQs and releases by region, or store events near you",
    options: [
      { type: 3, name: "kind", description: "Which events (default everything)", choices: [
        { name: "Everything", value: "all" }, { name: "DLCs (Disney Lorcana Challenges)", value: "dlc" }, { name: "CCQs", value: "ccq" },
        { name: "DLCs + CCQs", value: "comp" }, { name: "Set and product releases", value: "release" },
        { name: "Set Championships (needs near)", value: "sc" },
        { name: "LQs: Local Qualifier Set Championships (needs near)", value: "lq" },
        { name: "Prereleases (needs near)", value: "prerelease" },
        { name: "Weekly play: league nights, locals (needs near)", value: "other" }] },
      { type: 3, name: "region", description: "DLCs, CCQs: which region (default everywhere, or near's)", choices: [
        { name: "Everywhere", value: "all" }, ...CALENDAR_REGIONS.map((r) => ({ name: r.label, value: r.key }))] },
      { type: 3, name: "near", max_length: 60, description: "Postal code or town — 60614, M5V 3L9, Elgin IL" },
      { type: 4, name: "radius", description: "Store events: miles (default 50)", choices: [
        { name: "10 mi", value: 10 }, { name: "25 mi", value: 25 }, { name: "50 mi", value: 50 }, { name: "100 mi", value: 100 }] },
      privOpt,
    ],
  },
  {
    name: "meta", type: 1, ...EVERYWHERE,
    description: "What's winning: ink pairs in recent top cuts, the most-played cards, the latest big events",
    options: [privOpt],
  },
  {
    name: "decks", type: 1, ...EVERYWHERE,
    description: "Find decks and post them as packs.ink deck pictures: tournament decks or public ones",
    options: [
      // `deck` is required so that Discord opens its suggestions by itself; required options come first.
      { type: 1, name: "tournament", description: "Search tournament decks by colors, player, event or finish, and post up to 4 here", options: [
        { type: 3, name: "deck", required: true, autocomplete: true, max_length: 100, description: "Type colors, a player, an event or a finish: red green · tampa top 8" },
        { type: 3, name: "event", autocomplete: true, max_length: 100, description: "Only this event (default: every event, newest first)" },
      ] },
      { type: 1, name: "search", description: "Search tournament decks across every event, newest first", options: [
        { type: 3, name: "search", max_length: 80, description: "Format, inks, player, event: core red green · amber steel tampa · a player's name" },
        { type: 3, name: "card", autocomplete: true, max_length: 100, description: "Only decks that play this card" },
      ] },
      { type: 1, name: "public", description: "Decks people made public on packs.ink", options: [
        { type: 3, name: "search", max_length: 80, description: "Inks, coconut, a deck's or maker's name: red green · coconut" },
        { type: 3, name: "card", autocomplete: true, max_length: 100, description: "Only decks that play this card" },
      ] },
    ],
  },
  { name: "kaylee", type: 1, ...EVERYWHERE, description: "Kaylee's pack stats. Totally normal.", options: [privOpt] },
  { name: "help", type: 1, ...EVERYWHERE, description: "What this bot can do" },
  {
    name: "new", type: 1, ...EVERYWHERE,
    description: "The newest cards — everything revealed in the last four days",
    options: [privOpt],
  },
  {
    name: "set", type: 1, ...EVERYWHERE,
    description: "A set at a glance: release dates, box price vs box EV, chase cards, sealed",
    options: [{ type: 3, name: "set", autocomplete: true, max_length: 60, description: "Which set — hyperia city, azurite, set 5 (default: the newest)" }, privOpt],
  },
  {
    name: "open", type: 1, ...EVERYWHERE,
    description: "Open a booster pack (or a whole box) with real odds and real prices",
    options: [
      { type: 3, name: "set", autocomplete: true, max_length: 60, description: "Which set (default: the newest one out)" },
      { type: 5, name: "box", description: "Open a whole box — 24 packs" },
      privOpt,
    ],
  },
  {
    name: "live", type: 1, ...EVERYWHERE,
    description: "Follow a tournament live: standings, cut line, and your friends' tables and results",
    options: [
      { type: 1, name: "event", description: "An event right now: round, top of the standings, the cut line", options: [liveEventOpt(), privOpt] },
      { type: 1, name: "follow", description: "Post players' tables and results here every round: one by name, or search and tick several", options: [
        liveEventOpt(),
        { type: 3, name: "player", autocomplete: true, max_length: 100, description: "One player: the handle they show at the event" },
        { type: 3, name: "players", max_length: 200, description: "Several: names or a team tag, separated by commas. You tick who to follow" }] },
      { type: 1, name: "unfollow", description: "Stop following a player in this channel", options: [
        { type: 3, name: "player", required: true, autocomplete: true, max_length: 100, description: "Who to stop following" }] },
      { type: 1, name: "following", description: "Who this channel follows, with their record and table right now", options: [privOpt] },
      { type: 1, name: "feed", description: "Post round summaries and the final of an event in this channel (managers)", options: [
        liveEventOpt(),
        { type: 5, name: "round_summary", description: "A summary when each round completes (default on)" },
        { type: 5, name: "top_tables", description: "Include the top tables (default on)" },
        { type: 5, name: "cut_line", description: "Include the cut line (default on)" },
        { type: 5, name: "final", description: "Post the winner and final standings (default on)" },
        { type: 5, name: "best_pairs", description: "Post when the best player of an ink pair changes after a Swiss round (default off)" }] },
      { type: 1, name: "unfeed", description: "Stop an event's feed in this channel (managers)", options: [liveEventOpt()] },
      { type: 2, name: "team", description: "Saved teams: follow your whole group in an event, with a recap after every round", options: [
        { type: 1, name: "save", description: "Save a team: search an event's players and tick who is on it", options: [
          { type: 3, name: "name", required: true, max_length: 24, description: "Team name (1 to 24 letters, numbers, spaces)" },
          liveEventOpt(),
          { type: 3, name: "players", max_length: 200, description: "Names or a team tag, separated by commas (default: who this channel follows in that event)" }] },
        { type: 1, name: "watch", description: "Follow every team member registered in an event here, with a recap after each round", options: [
          liveTeamOpt(), liveEventOpt(),
          { type: 5, name: "recap", description: "Post a recap of the team after each round (default on)" }] },
        { type: 1, name: "unwatch", description: "Stop watching a team in an event here, and drop the follows it added", options: [liveTeamOpt(), liveEventOpt()] },
        { type: 1, name: "list", description: "The teams saved in this server" },
        { type: 1, name: "delete", description: "Delete a saved team", options: [liveTeamOpt()] },
      ] },
    ],
  },
  {
    name: "reports", type: 1, integration_types: [0], contexts: [0],
    description: "A daily or weekly price movers report in a channel",
    // Manage Server. Discord hides the command from everyone else; the handler
    // checks the permission again anyway.
    default_member_permissions: "32",
    options: [
      { type: 1, name: "daily", description: "Post the day's price moves that held (quiet days post nothing)", options: reportOpts() },
      { type: 1, name: "weekly", description: "Post the week's movers every Monday at 9 AM Central", options: reportOpts() },
      { type: 1, name: "send", description: "Post the latest report here, now", options: [
        { type: 3, name: "report", description: "Which report (default: daily)", choices: [
          { name: "Daily movers", value: "daily" }, { name: "Last weekly report", value: "weekly" }] }] },
      { type: 1, name: "off", description: "Stop the reports in a channel", options: [channelOpt()] },
      { type: 1, name: "status", description: "Which channels get reports" },
    ],
  },
];

function liveEventOpt() {
  return { type: 3, name: "event", required: true, max_length: 200, description: "The Ravensburger Play event link, or its number" };
}
function liveTeamOpt() {
  return { type: 3, name: "team", required: true, autocomplete: true, max_length: 24, description: "A team saved in this server" };
}
function channelOpt() {
  return { type: 7, name: "channel", description: "Channel (default: this one)", channel_types: [0, 5] };
}
function reportOpts() {
  return [channelOpt()];
}
