// index.js (UPDATED)
require("dotenv").config();
const { Client, GatewayIntentBits } = require("discord.js");

const mines = require("./mines");
const coinflip = require("./CoinFlip");
const blackjack = require("./blackjack");
const tickets = require("./tickets");
const tip = require("./tip");

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

// -----------------------
// ✅ Safe interaction helpers
// -----------------------
async function safeReply(interaction, payload) {
  // NOTE: if interaction was deferred/replied -> must editReply/followUp, not reply
  if (interaction.deferred || interaction.replied) {
    return interaction.editReply(payload);
  }
  return interaction.reply(payload);
}

async function safeFollowUp(interaction, payload) {
  if (interaction.deferred || interaction.replied) {
    return interaction.followUp(payload);
  }
  return interaction.reply(payload);
}

async function safeUpdate(interaction, payload) {
  // For component interactions:
  // - if not yet responded -> update()
  // - if already responded/deferred -> editReply()
  if (interaction.deferred || interaction.replied) {
    return interaction.editReply(payload);
  }
  return interaction.update(payload);
}

function injectHelpers(mod) {
  mod.setReplyHelpers?.({ safeReply, safeFollowUp, safeUpdate });
}

// inject helpers into all modules (if they support it)
injectHelpers(mines);
injectHelpers(coinflip);
injectHelpers(blackjack);
injectHelpers(tickets);
injectHelpers(tip);

client.once("ready", () => {
  console.log(`✅ Logged in as ${client.user.tag}`);

  mines.setClient?.(client);
  coinflip.setClient?.(client);
  blackjack.setClient?.(client);
  tickets.setClient?.(client);
  tip.setClient?.(client);
});

client.on("interactionCreate", async (interaction) => {
  try {
    // -----------------------
    // Slash commands
    // -----------------------
    if (interaction.isChatInputCommand()) {
      const cmd = interaction.commandName;

      // ❗ IMPORTANT:
      // We DO NOT defer globally here.
      // Each module decides when it needs deferReply().
      // This prevents InteractionAlreadyReplied errors for fast commands like /balance.

      // Admin / ticket panels
      if (cmd === "setup" || cmd === "testcreate") {
        return tickets.onInteraction(interaction);
      }

      // TIP SYSTEM
      if (cmd === "tip") {
        return tip.onInteraction(interaction);
      }

      // Coinflip
      if (cmd === "flip" || cmd === "coinflip") {
        return coinflip.onInteraction(interaction);
      }

      // Blackjack
      if (cmd === "blackjack" || cmd === "bj") {
        return blackjack.onInteraction(interaction);
      }

      // Everything else -> mines (balance, addbalance, mines, multipliers)
      return mines.onInteraction(interaction);
    }

    // -----------------------
    // Buttons
    // -----------------------
    if (interaction.isButton()) {
      const id = interaction.customId;

      if (id.startsWith("t:")) return tickets.onInteraction(interaction);
      if (id.startsWith("cf:")) return coinflip.onInteraction(interaction);
      if (id.startsWith("bj:")) return blackjack.onInteraction(interaction);
      if (id.startsWith("m:")) return mines.onInteraction(interaction);

      return;
    }

    // -----------------------
    // Select menus
    // -----------------------
    if (interaction.isStringSelectMenu()) {
      const id = interaction.customId;

      if (id.startsWith("t:")) return tickets.onInteraction(interaction);

      return;
    }

    // -----------------------
    // Modals
    // -----------------------
    if (interaction.isModalSubmit()) {
      const id = interaction.customId;

      if (id.startsWith("t:")) return tickets.onInteraction(interaction);

      return;
    }
  } catch (err) {
    console.error("Interaction error:", err);

    // flags: 64 = ephemeral (ephemeral option is deprecated)
    const msg = { content: "❌ Error.", flags: 64 };

    try {
      if (interaction.isRepliable()) {
        if (interaction.deferred || interaction.replied) {
          await interaction.followUp(msg);
        } else {
          await interaction.reply(msg);
        }
      }
    } catch {}
  }
});

client.login(process.env.DISCORD_TOKEN);
``
