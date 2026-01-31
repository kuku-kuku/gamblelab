const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
} = require("discord.js");
const balance = require("./balance");

// ===== Configuration =====
const ROWS = 5;
const COLS = 5;
const GRID_SIZE = ROWS * COLS;
const HOUSE_EDGE = 0.01;
const EPHEMERAL = { flags: 64 };

const MINES_CHANNEL_ID = "1466708932033515672";
const ANNOUNCE_CHANNEL_ID = "1466798668601364795";

// ===== Storage =====
const games = new Map();
let client = null;

// Set client reference from index.js
function setClient(c) {
  client = c;
}

// Announce win in public channel
async function announceWin(userId, username, bet, win, mult, game) {
  if (!client) return;
  
  try {
    const channel = await client.channels.fetch(ANNOUNCE_CHANNEL_ID);
    if (!channel) return;
    
    const profit = win - bet;
    const picks = game.opened.size;
    
    const embed = {
      color: 0x00ff00, // Green
      author: {
        name: `💎 ${username} won in Mines!`,
      },
      fields: [
        { name: "Won", value: `**${balance.format(win)}**`, inline: true },
        { name: "Multiplier", value: `**x${mult}**`, inline: true },
        { name: "Profit", value: `+${balance.format(profit)}`, inline: true },
        { name: "Bet", value: balance.format(bet), inline: true },
        { name: "Mines", value: `💣 ${game.minesCount}`, inline: true },
        { name: "Tiles", value: `💎 ${picks}`, inline: true },
      ],
      timestamp: new Date().toISOString(),
    };
    
    await channel.send({ embeds: [embed] });
  } catch (e) {
    console.error("Announce error:", e.message);
  }
}

// ===== PRE-COMPUTED MULTIPLIERS =====
const MULTIPLIER_CACHE = new Map();

(function precompute() {
  for (let mines = 1; mines < GRID_SIZE; mines++) {
    const safeTiles = GRID_SIZE - mines;
    let prob = 1;
    for (let picks = 1; picks <= safeTiles; picks++) {
      prob *= (safeTiles - picks + 1) / (GRID_SIZE - picks + 1);
      const fair = 1 / prob;
      const mult = Math.max(1.01, Number((fair * (1 - HOUSE_EDGE)).toFixed(2)));
      MULTIPLIER_CACHE.set(`${mines}-${picks}`, mult);
    }
  }
})();

const getMult = (m, k) => k <= 0 ? 1 : (MULTIPLIER_CACHE.get(`${m}-${k}`) || 1);

// ===== Mine generation =====
function createMines(n) {
  const s = new Set();
  while (s.size < n) s.add(Math.floor(Math.random() * GRID_SIZE));
  return s;
}

// ===== UI Builders =====
function buildContent(game, userId, status = "") {
  const picks = game.opened.size;
  const mult = getMult(game.minesCount, picks);
  const cashout = Math.floor(game.bet * mult);
  const bal = balance.get(userId);
  const maxSafe = GRID_SIZE - game.minesCount;
  
  // Next multiplier
  const nextMult = getMult(game.minesCount, picks + 1);
  const nextWin = Math.floor(game.bet * nextMult);

  let text = status ? `${status}\n\n` : "";
  text += `💣 **${game.minesCount} mines** | 🎯 Bet: **${balance.format(game.bet)}** | 💎 **${picks}/${maxSafe}**\n`;
  text += `💼 Balance: **${balance.format(bal)}**`;
  
  // Show next multiplier only if game is active and not all tiles revealed
  if (!game.finished && picks < maxSafe) {
    text += `\n\n📈 Next tile: **x${nextMult}** → **${balance.format(nextWin)}**`;
  }

  return text;
}

function buildBoard(game) {
  const rows = [];
  for (let r = 0; r < ROWS; r++) {
    const row = new ActionRowBuilder();
    for (let c = 0; c < COLS; c++) {
      const idx = r * COLS + c;
      const isOpened = game.opened.has(idx);
      const isMine = game.mines.has(idx);
      const isHit = game.exploded && game.mineHitIndex === idx;

      let label, style;
      if (game.finished) {
        if (isMine) {
          label = isHit ? "💥" : "💣";
          style = ButtonStyle.Danger;
        } else {
          label = "💎";
          style = ButtonStyle.Success;
        }
      } else if (isOpened) {
        label = "💎";
        style = ButtonStyle.Success;
      } else {
        label = "⬜";
        style = ButtonStyle.Secondary;
      }

      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`m:p:${idx}`)
          .setLabel(label)
          .setStyle(style)
          .setDisabled(game.finished || isOpened)
      );
    }
    rows.push(row);
  }
  return rows;
}

function buildControls(game) {
  const picks = game.opened.size;
  const mult = getMult(game.minesCount, picks);
  const cashout = Math.floor(game.bet * mult);

  if (!game.finished) {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("m:cash")
        .setLabel(`💰 ${balance.format(cashout)} (x${mult})`)
        .setStyle(ButtonStyle.Success)
        .setDisabled(picks === 0)
    );
  }

  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("m:again").setLabel("🔁 Same").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("m:double").setLabel("2x").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("m:half").setLabel("½").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("m:allin").setLabel("🔥 All-in").setStyle(ButtonStyle.Danger)
  );
}

// ===== Game state =====
function createGame(userId, bet, minesCount) {
  const game = {
    userId,
    bet,
    minesCount,
    mines: createMines(minesCount),
    opened: new Set(),
    finished: false,
    exploded: false,
    mineHitIndex: null,
    lastBet: bet,
    lastMines: minesCount,
    boardMessageId: null,
    controlsMessageId: null,
  };
  games.set(userId, game);
  return game;
}

// ===== Update helpers =====
async function updateBoard(interaction, game) {
  if (!game?.boardMessageId) return;
  try {
    await interaction.webhook.editMessage(game.boardMessageId, {
      content: buildContent(game, game.userId, game.finished ? (game.exploded ? `💥 **BOOM!** Lost **${game.bet}**` : `💰 **Won!**`) : ""),
      components: buildBoard(game),
    });
  } catch (e) {
    console.error("updateBoard error:", e.message);
  }
}

async function updateControls(interaction, game) {
  if (!game?.controlsMessageId) return;
  try {
    await interaction.webhook.editMessage(game.controlsMessageId, {
      content: "🎛️ **Controls:**",
      components: [buildControls(game)],
    });
  } catch (e) {
    console.error("updateControls error:", e.message);
  }
}

// ===== Handlers =====
async function handleBalance(i) {
  await i.reply({ content: `💼 Your balance: **${balance.format(balance.get(i.user.id))}** coins`, ...EPHEMERAL });
}

async function handleAddBalance(i) {
  if (!i.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    return i.reply({ content: "⛔ Admin only.", ...EPHEMERAL });
  }

  const user = i.options.getUser("user", true);
  const amount = i.options.getInteger("amount", true);

  if (amount <= 0) return i.reply({ content: "❌ Amount must be > 0.", ...EPHEMERAL });

  balance.add(user.id, amount);
  await i.reply({ content: `✅ Added **${balance.format(amount)}** to <@${user.id}>. Balance: **${balance.format(balance.get(user.id))}**`, ...EPHEMERAL });
}

async function handleMinesStart(i) {
  const userId = i.user.id;
  
  // Check if user already has an active game
  const existingGame = games.get(userId);
  if (existingGame && !existingGame.finished) {
    return i.reply({ content: "❌ You already have an active game. Finish it first or cashout!", ...EPHEMERAL });
  }
  
  const betInput = i.options.getString("bet", true);
  const bet = balance.parse(betInput);
  const minesCount = i.options.getInteger("mines", true);

  if (isNaN(bet) || bet <= 0) return i.reply({ content: "❌ Invalid bet. Use: 100, 10k, 1m", ...EPHEMERAL });
  if (minesCount < 1 || minesCount >= GRID_SIZE) return i.reply({ content: `❌ Mines 1-${GRID_SIZE - 1}.`, ...EPHEMERAL });

  const bal = balance.get(userId);
  if (bet > bal) return i.reply({ content: `❌ Need **${balance.format(bet)}**, have **${balance.format(bal)}**.`, ...EPHEMERAL });

  balance.subtract(userId, bet);
  const game = createGame(userId, bet, minesCount);

  // Board message
  const boardMsg = await i.reply({
    content: buildContent(game, userId, "🎮 **Game started!** Pick tiles to reveal 💎"),
    components: buildBoard(game),
    ...EPHEMERAL,
    fetchReply: true,
  });
  game.boardMessageId = boardMsg.id;

  // Controls message
  const controlsMsg = await i.followUp({
    content: "🎛️ **Controls:**",
    components: [buildControls(game)],
    ...EPHEMERAL,
  });
  game.controlsMessageId = controlsMsg.id;
}

async function handleMultipliers(i) {
  const minesCount = i.options.getInteger("mines", true);

  if (minesCount < 1 || minesCount >= GRID_SIZE) {
    return i.reply({ content: `❌ Mines 1-${GRID_SIZE - 1}.`, ...EPHEMERAL });
  }

  const maxPicks = GRID_SIZE - minesCount;
  let text = `📊 **${minesCount} mines** (${GRID_SIZE} tiles)\n\`\`\`\n`;
  for (let p = 1; p <= maxPicks; p++) {
    text += `${p}: x${getMult(minesCount, p)}\n`;
  }
  text += "```";

  await i.reply({ content: text, ...EPHEMERAL });
}

async function handlePick(i, idx) {
  const userId = i.user.id;
  const game = games.get(userId);

  if (!game || game.userId !== userId) return i.reply({ content: "❌ No game. Use `/mines`.", ...EPHEMERAL });
  if (game.finished) return i.reply({ content: "⚠️ Game over. Use replay buttons.", ...EPHEMERAL });
  if (idx < 0 || idx >= GRID_SIZE || game.opened.has(idx)) return i.reply({ content: "⚠️ Invalid tile.", ...EPHEMERAL });

  // Hit mine
  if (game.mines.has(idx)) {
    game.finished = true;
    game.exploded = true;
    game.mineHitIndex = idx;

    // Update both in parallel
    await Promise.all([
      i.update({
        content: buildContent(game, userId, `💥 **BOOM!** Lost **${balance.format(game.bet)}**`),
        components: buildBoard(game),
      }),
      updateControls(i, game)
    ]);
    return;
  }

  // Safe
  game.opened.add(idx);

  // Perfect clear
  if (game.opened.size === GRID_SIZE - game.minesCount) {
    game.finished = true;
    const mult = getMult(game.minesCount, game.opened.size);
    const win = Math.floor(game.bet * mult);
    balance.add(userId, win);

    // Update both in parallel, announce after
    await Promise.all([
      i.update({
        content: buildContent(game, userId, `🏆 **PERFECT!** Won **${balance.format(win)}**! (x${mult})`),
        components: buildBoard(game),
      }),
      updateControls(i, game)
    ]);
    
    // Announce win (don't wait)
    announceWin(userId, i.user.username, game.bet, win, mult, game);
    return;
  }

  // Regular safe pick - only update board (controls cashout value updates via buildControls)
  await Promise.all([
    i.update({
      content: buildContent(game, userId, "✅ **Safe!**"),
      components: buildBoard(game),
    }),
    updateControls(i, game)
  ]);
}

async function handleCashout(i) {
  const userId = i.user.id;
  const game = games.get(userId);

  if (!game || game.userId !== userId) return i.reply({ content: "❌ No game.", ...EPHEMERAL });
  if (game.finished || game.opened.size === 0) return i.reply({ content: "⚠️ Can't cashout.", ...EPHEMERAL });

  const mult = getMult(game.minesCount, game.opened.size);
  const win = Math.floor(game.bet * mult);

  balance.add(userId, win);
  game.finished = true;

  // Update both in parallel
  await Promise.all([
    i.update({
      content: "🎛️ **Controls:**",
      components: [buildControls(game)],
    }),
    i.webhook.editMessage(game.boardMessageId, {
      content: buildContent(game, userId, `💰 **CASHOUT!** Won **${balance.format(win)}**! (x${mult})`),
      components: buildBoard(game),
    }).catch(e => console.error("Cashout board update error:", e.message))
  ]);

  // Announce win (don't wait)
  announceWin(userId, i.user.username, game.bet, win, mult, game);
}

async function handleReplay(i, mode) {
  const userId = i.user.id;
  const game = games.get(userId);

  if (!game || game.userId !== userId) return i.reply({ content: "❌ No previous game.", ...EPHEMERAL });
  if (!game.finished) return i.reply({ content: "⚠️ Finish current game.", ...EPHEMERAL });

  const bal = balance.get(userId);
  let bet = game.lastBet;

  if (mode === "double") bet *= 2;
  else if (mode === "half") bet = Math.max(1, Math.floor(bet / 2));
  else if (mode === "allin") bet = bal;

  if (bet <= 0) bet = 1;
  if (bet > bal) return i.reply({ content: `❌ Need **${balance.format(bet)}**, have **${balance.format(bal)}**.`, ...EPHEMERAL });

  balance.subtract(userId, bet);

  // Create new game, keep message IDs
  const oldBoardId = game.boardMessageId;
  const oldControlsId = game.controlsMessageId;

  const newGame = createGame(userId, bet, game.lastMines);
  newGame.boardMessageId = oldBoardId;
  newGame.controlsMessageId = oldControlsId;

  // Update both in parallel
  await Promise.all([
    i.update({
      content: "🎛️ **Controls:**",
      components: [buildControls(newGame)],
    }),
    i.webhook.editMessage(oldBoardId, {
      content: buildContent(newGame, userId, "🎮 **New game!** Pick tiles to reveal 💎"),
      components: buildBoard(newGame),
    }).catch(e => console.error("Replay board update error:", e.message))
  ]);
}

// ===== Router =====
async function onInteraction(i) {
  try {
    const isMinesSlash = i.isChatInputCommand() && (i.commandName === "mines" || i.commandName === "multipliers");
    const isMinesButton = i.isButton() && i.customId?.startsWith("m:");

    if ((isMinesSlash || isMinesButton) && i.channelId !== MINES_CHANNEL_ID) {
      return i.reply({ content: `❌ **Mines galima žaisti tik <#${MINES_CHANNEL_ID}>.**`, ...EPHEMERAL });
    }

    if (i.isChatInputCommand()) {
      if (i.commandName === "balance") return handleBalance(i);
      if (i.commandName === "addbalance") return handleAddBalance(i);
      if (i.commandName === "mines") return handleMinesStart(i);
      if (i.commandName === "multipliers") return handleMultipliers(i);
    }

    if (i.isButton()) {
      const [, action, payload] = i.customId.split(":");

      if (action === "p") return handlePick(i, +payload);
      if (action === "cash") return handleCashout(i);
      if (action === "again") return handleReplay(i, "again");
      if (action === "double") return handleReplay(i, "double");
      if (action === "half") return handleReplay(i, "half");
      if (action === "allin") return handleReplay(i, "allin");
    }
  } catch (err) {
    console.error("Mines error:", err);
    const r = i.replied || i.deferred ? i.followUp.bind(i) : i.reply.bind(i);
    await r({ content: "❌ Error.", ...EPHEMERAL }).catch(() => {});
  }
}

module.exports = { onInteraction, setClient };