const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require("discord.js");
const balance = require("./balance");

// ===== Configuration =====
const CHANNEL_ID = "1466725722952437771";
const ANNOUNCE_CHANNEL_ID = "1466798668601364795";
const HOUSE_EDGE = 0.01;
const MULTIPLIER = +(2 * (1 - HOUSE_EDGE)).toFixed(2); // x1.98
const EPHEMERAL = { flags: 64 };

// ===== Storage =====
const lastGames = new Map();
let client = null;

function setClient(c) {
  client = c;
}

async function announceWin(userId, username, bet, win) {
  if (!client) return;
  
  try {
    const channel = await client.channels.fetch(ANNOUNCE_CHANNEL_ID);
    if (!channel) return;
    
    const profit = win - bet;
    
    const embed = {
      color: 0xffd700, // Gold
      author: {
        name: `🪙 ${username} won in Coinflip!`,
      },
      fields: [
        { name: "Won", value: `**${balance.format(win)}**`, inline: true },
        { name: "Multiplier", value: `**x${MULTIPLIER}**`, inline: true },
        { name: "Profit", value: `+${balance.format(profit)}`, inline: true },
      ],
      timestamp: new Date().toISOString(),
    };
    
    await channel.send({ embeds: [embed] });
  } catch (e) {
    console.error("Announce error:", e.message);
  }
}

// ===== Game Logic =====
const flip = () => Math.random() < 0.5 ? "heads" : "tails";

function buildResult(uid, bet, choice, result, won) {
  const winAmt = Math.floor(bet * MULTIPLIER);
  const coin = result === "heads" ? "🪙" : "⚫";
  
  let t = `${coin} **${result.toUpperCase()}!** `;
  t += won ? `You win! **+${balance.format(winAmt)}**` : `You lose! **-${balance.format(bet)}**`;
  t += `\n💼 Balance: **${balance.format(balance.get(uid))}**`;
  
  return t;
}

function buildControls() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("cf:a").setLabel("🔁 Same").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("cf:d").setLabel("2x").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("cf:h").setLabel("½").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("cf:f").setLabel("🔥 All-in").setStyle(ButtonStyle.Danger)
    )
  ];
}

function buildChoiceButtons(bet) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`cf:pick:heads:${bet}`).setLabel("🪙 Heads").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`cf:pick:tails:${bet}`).setLabel("⚫ Tails").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("cf:cancel").setLabel("❌").setStyle(ButtonStyle.Secondary)
    )
  ];
}

// ===== Handlers =====
async function handleFlip(i) {
  const uid = i.user.id;
  
  // Check if user already has an active game (waiting to pick)
  const existingGame = lastGames.get(uid);
  if (existingGame && existingGame.lastChoice === null) {
    return i.reply({ content: "❌ You already have an active flip. Pick heads or tails first!", ...EPHEMERAL });
  }
  
  const betInput = i.options.getString("bet", true);
  const bet = balance.parse(betInput);
  
  if (isNaN(bet) || bet <= 0) return i.reply({ content: "❌ Invalid bet. Use: 100, 10k, 1m", ...EPHEMERAL });
  
  const bal = balance.get(uid);
  if (bet > bal) return i.reply({ content: `❌ Need **${balance.format(bet)}**, have **${balance.format(bal)}**`, ...EPHEMERAL });
  
  lastGames.set(uid, { bet, lastChoice: null });
  
  await i.reply({
    content: `🎰 **Coin Flip** | Bet: **${balance.format(bet)}** | Win: **${balance.format(Math.floor(bet * MULTIPLIER))}** (x${MULTIPLIER})\n💼 Balance: **${balance.format(bal)}**\n\nPick:`,
    components: buildChoiceButtons(bet),
    ...EPHEMERAL
  });
}

async function handlePick(i, choice, bet) {
  const uid = i.user.id;
  
  const bal = balance.get(uid);
  if (bet > bal) return i.reply({ content: `❌ Need **${balance.format(bet)}**, have **${balance.format(bal)}**`, ...EPHEMERAL });
  
  balance.subtract(uid, bet);
  
  const result = flip();
  const won = result === choice;
  
  if (won) {
    const winAmt = Math.floor(bet * MULTIPLIER);
    balance.add(uid, winAmt);
    await announceWin(uid, i.user.username, bet, winAmt);
  }
  
  lastGames.set(uid, { bet, lastChoice: choice });
  
  await i.update({
    content: buildResult(uid, bet, choice, result, won),
    components: buildControls()
  });
}

async function handleCancel(i) {
  lastGames.delete(i.user.id);
  await i.update({ content: "❌ Cancelled", components: [] });
}

async function handleReplay(i, mode) {
  const uid = i.user.id;
  const last = lastGames.get(uid);
  
  if (!last) return i.reply({ content: "❌ No previous game", ...EPHEMERAL });
  
  const bal = balance.get(uid);
  let bet = last.bet;
  
  if (mode === "d") bet *= 2;
  else if (mode === "h") bet = Math.max(1, Math.floor(bet / 2));
  else if (mode === "f") bet = bal;
  
  if (bet <= 0) bet = 1;
  if (bet > bal) return i.reply({ content: `❌ Need **${balance.format(bet)}**, have **${balance.format(bal)}**`, ...EPHEMERAL });
  
  // Always show choice buttons
  lastGames.set(uid, { bet, lastChoice: null });
  
  await i.update({
    content: `🎰 **Coin Flip** | Bet: **${balance.format(bet)}** | Win: **${balance.format(Math.floor(bet * MULTIPLIER))}** (x${MULTIPLIER})\n💼 Balance: **${balance.format(bal)}**\n\nPick:`,
    components: buildChoiceButtons(bet)
  });
}

// ===== Router =====
async function onInteraction(i) {
  try {
    if (i.isChatInputCommand()) {
      // Channel restriction for slash commands
      if (i.channelId !== CHANNEL_ID) {
        return i.reply({ content: `❌ **Coinflip galima žaisti tik <#${CHANNEL_ID}>.**`, ...EPHEMERAL });
      }
      if (i.commandName === "flip" || i.commandName === "coinflip") return handleFlip(i);
    }
    
    if (i.isButton()) {
      const parts = i.customId.split(":");
      const [, action] = parts;
      
      if (action === "pick") return handlePick(i, parts[2], +parts[3]);
      if (action === "cancel") return handleCancel(i);
      if (action === "a") return handleReplay(i, "a");
      if (action === "d") return handleReplay(i, "d");
      if (action === "h") return handleReplay(i, "h");
      if (action === "f") return handleReplay(i, "f");
    }
  } catch (e) {
    console.error(e);
    const r = i.replied || i.deferred ? i.followUp.bind(i) : i.reply.bind(i);
    await r({ content: "❌ Error", ...EPHEMERAL }).catch(() => {});
  }
}

module.exports = { onInteraction, setClient };