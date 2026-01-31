const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require("discord.js");
const balance = require("./balance");

// ===== Configuration =====
const CHANNEL_ID = "1466737272270360617"; // TODO: replace
const ANNOUNCE_CHANNEL_ID = "1466798668601364795";
const EPHEMERAL = { flags: 64 };
const BLACKJACK_PAYOUT = 2.5; // 3:2 payout for blackjack
const WIN_PAYOUT = 2; // 1:1 payout for regular win

// ===== Storage =====
const games = new Map();
let client = null;

function setClient(c) {
  client = c;
}

async function announceWin(username, bet, win, isBlackjack) {
  if (!client) return;
  
  try {
    const channel = await client.channels.fetch(ANNOUNCE_CHANNEL_ID);
    if (!channel) return;
    
    const profit = win - bet;
    const mult = isBlackjack ? BLACKJACK_PAYOUT : WIN_PAYOUT;
    
    const embed = {
      color: isBlackjack ? 0xff00ff : 0x00ffff, // Magenta for BJ, Cyan for regular
      author: {
        name: isBlackjack ? `🃏 ${username} hit BLACKJACK!` : `🃏 ${username} won in Blackjack!`,
      },
      fields: [
        { name: "Won", value: `**${balance.format(win)}**`, inline: true },
        { name: "Multiplier", value: `**x${mult}**`, inline: true },
        { name: "Profit", value: `+${balance.format(profit)}`, inline: true },
      ],
      timestamp: new Date().toISOString(),
    };
    
    await channel.send({ embeds: [embed] });
  } catch (e) {
    console.error("Announce error:", e.message);
  }
}

// ===== Card Logic =====
const SUITS = ["♠", "♥", "♦", "♣"];
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];

function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ suit, rank });
    }
  }
  // Shuffle
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function cardValue(card) {
  if (["J", "Q", "K"].includes(card.rank)) return 10;
  if (card.rank === "A") return 11;
  return parseInt(card.rank);
}

function handValue(hand) {
  let value = 0;
  let aces = 0;
  
  for (const card of hand) {
    value += cardValue(card);
    if (card.rank === "A") aces++;
  }
  
  // Convert aces from 11 to 1 if busting
  while (value > 21 && aces > 0) {
    value -= 10;
    aces--;
  }
  
  return value;
}

function formatCard(card) {
  const red = ["♥", "♦"].includes(card.suit);
  return `${card.rank}${card.suit}`;
}

function formatHand(hand, hideSecond = false) {
  if (hideSecond && hand.length >= 2) {
    return `${formatCard(hand[0])} 🂠`;
  }
  return hand.map(formatCard).join(" ");
}

function isBlackjack(hand) {
  return hand.length === 2 && handValue(hand) === 21;
}

// ===== UI =====
function buildContent(game, userId, status = "", reveal = false) {
  const playerValue = handValue(game.playerHand);
  const dealerValue = handValue(game.dealerHand);
  const bal = balance.get(userId);
  
  let text = status ? `${status}\n\n` : "";
  
  // Dealer hand
  if (reveal || game.finished) {
    text += `🎩 Dealer: ${formatHand(game.dealerHand)} (${dealerValue})\n`;
  } else {
    text += `🎩 Dealer: ${formatHand(game.dealerHand, true)} (?)\n`;
  }
  
  // Player hand
  text += `🎮 You: ${formatHand(game.playerHand)} (${playerValue})\n\n`;
  text += `🎯 Bet: **${balance.format(game.bet)}** | 💼 Balance: **${balance.format(bal)}**`;
  
  return text;
}

function buildControls(game) {
  if (game.finished) {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("bj:again").setLabel("🔁 Same").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("bj:double").setLabel("2x").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("bj:half").setLabel("½").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("bj:allin").setLabel("🔥 All-in").setStyle(ButtonStyle.Danger)
    );
  }
  
  const canDouble = game.playerHand.length === 2 && balance.get(game.userId) >= game.bet;
  
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("bj:hit").setLabel("🃏 Hit").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("bj:stand").setLabel("✋ Stand").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("bj:doubledown")
      .setLabel("⏫ Double")
      .setStyle(ButtonStyle.Success)
      .setDisabled(!canDouble)
  );
}

// ===== Game Logic =====
function createGame(userId, bet) {
  const deck = createDeck();
  
  const game = {
    userId,
    bet,
    deck,
    playerHand: [deck.pop(), deck.pop()],
    dealerHand: [deck.pop(), deck.pop()],
    finished: false,
    lastBet: bet,
  };
  
  games.set(userId, game);
  return game;
}

async function dealerPlay(game) {
  // Dealer hits until 17+
  while (handValue(game.dealerHand) < 17) {
    game.dealerHand.push(game.deck.pop());
  }
}

function determineWinner(game) {
  const playerValue = handValue(game.playerHand);
  const dealerValue = handValue(game.dealerHand);
  const playerBJ = isBlackjack(game.playerHand);
  const dealerBJ = isBlackjack(game.dealerHand);
  
  // Both blackjack = push
  if (playerBJ && dealerBJ) {
    return { result: "push", payout: game.bet, message: "🤝 **Push!** Both Blackjack!" };
  }
  
  // Player blackjack
  if (playerBJ) {
    const win = Math.floor(game.bet * BLACKJACK_PAYOUT);
    return { result: "blackjack", payout: win, message: `🎉 **BLACKJACK!** Won **${balance.format(win)}**!` };
  }
  
  // Dealer blackjack
  if (dealerBJ) {
    return { result: "lose", payout: 0, message: "😞 **Dealer Blackjack!** You lose." };
  }
  
  // Player bust
  if (playerValue > 21) {
    return { result: "lose", payout: 0, message: "💥 **Bust!** You lose." };
  }
  
  // Dealer bust
  if (dealerValue > 21) {
    const win = Math.floor(game.bet * WIN_PAYOUT);
    return { result: "win", payout: win, message: `🎉 **Dealer busts!** Won **${balance.format(win)}**!` };
  }
  
  // Compare values
  if (playerValue > dealerValue) {
    const win = Math.floor(game.bet * WIN_PAYOUT);
    return { result: "win", payout: win, message: `🎉 **You win!** Won **${balance.format(win)}**!` };
  }
  
  if (playerValue < dealerValue) {
    return { result: "lose", payout: 0, message: "😞 **Dealer wins.** You lose." };
  }
  
  return { result: "push", payout: game.bet, message: "🤝 **Push!** Bet returned." };
}

// ===== Handlers =====
async function handleBlackjack(i) {
  const userId = i.user.id;
  
  // Check if user already has an active game
  const existingGame = games.get(userId);
  if (existingGame && !existingGame.finished) {
    return i.reply({ content: "❌ You already have an active game. Finish it first!", ...EPHEMERAL });
  }
  
  const betInput = i.options.getString("bet", true);
  const bet = balance.parse(betInput);
  
  if (isNaN(bet) || bet <= 0) return i.reply({ content: "❌ Invalid bet. Use: 100, 10k, 1m", ...EPHEMERAL });
  
  const bal = balance.get(userId);
  if (bet > bal) return i.reply({ content: `❌ Need **${balance.format(bet)}**, have **${balance.format(bal)}**`, ...EPHEMERAL });
  
  balance.subtract(userId, bet);
  const game = createGame(userId, bet);
  
  // Check for immediate blackjack
  if (isBlackjack(game.playerHand)) {
    game.finished = true;
    const { payout, message } = determineWinner(game);
    balance.add(userId, payout);
    
    if (payout > game.bet) {
      await announceWin(i.user.username, bet, payout, true);
    }
    
    return i.reply({
      content: buildContent(game, userId, message, true),
      components: [buildControls(game)],
      ...EPHEMERAL
    });
  }
  
  await i.reply({
    content: buildContent(game, userId, "🃏 **Blackjack!** Hit or Stand?"),
    components: [buildControls(game)],
    ...EPHEMERAL
  });
}

async function handleHit(i) {
  const userId = i.user.id;
  const game = games.get(userId);
  
  if (!game || game.userId !== userId) return i.reply({ content: "❌ No game. Use `/blackjack`", ...EPHEMERAL });
  if (game.finished) return i.reply({ content: "⚠️ Game over.", ...EPHEMERAL });
  
  // Deal card
  game.playerHand.push(game.deck.pop());
  const playerValue = handValue(game.playerHand);
  
  // Bust
  if (playerValue > 21) {
    game.finished = true;
    const { message } = determineWinner(game);
    
    return i.update({
      content: buildContent(game, userId, message, true),
      components: [buildControls(game)]
    });
  }
  
  // 21 - auto stand
  if (playerValue === 21) {
    return handleStandLogic(i, game);
  }
  
  await i.update({
    content: buildContent(game, userId, `🃏 Hit! You have ${playerValue}.`),
    components: [buildControls(game)]
  });
}

async function handleStandLogic(i, game) {
  const userId = game.userId;
  
  game.finished = true;
  await dealerPlay(game);
  
  const { result, payout, message } = determineWinner(game);
  balance.add(userId, payout);
  
  if (result === "win" || result === "blackjack") {
    await announceWin(i.user.username, game.bet, payout, result === "blackjack");
  }
  
  await i.update({
    content: buildContent(game, userId, message, true),
    components: [buildControls(game)]
  });
}

async function handleStand(i) {
  const userId = i.user.id;
  const game = games.get(userId);
  
  if (!game || game.userId !== userId) return i.reply({ content: "❌ No game.", ...EPHEMERAL });
  if (game.finished) return i.reply({ content: "⚠️ Game over.", ...EPHEMERAL });
  
  await handleStandLogic(i, game);
}

async function handleDoubleDown(i) {
  const userId = i.user.id;
  const game = games.get(userId);
  
  if (!game || game.userId !== userId) return i.reply({ content: "❌ No game.", ...EPHEMERAL });
  if (game.finished) return i.reply({ content: "⚠️ Game over.", ...EPHEMERAL });
  if (game.playerHand.length !== 2) return i.reply({ content: "⚠️ Can only double on first action.", ...EPHEMERAL });
  
  const bal = balance.get(userId);
  if (bal < game.bet) return i.reply({ content: `❌ Need **${balance.format(game.bet)}** more to double.`, ...EPHEMERAL });
  
  // Double the bet
  balance.subtract(userId, game.bet);
  game.bet *= 2;
  game.lastBet = game.bet / 2; // Keep original bet for replay
  
  // Deal one card and stand
  game.playerHand.push(game.deck.pop());
  
  const playerValue = handValue(game.playerHand);
  
  if (playerValue > 21) {
    game.finished = true;
    const { message } = determineWinner(game);
    
    return i.update({
      content: buildContent(game, userId, message, true),
      components: [buildControls(game)]
    });
  }
  
  await handleStandLogic(i, game);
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
  if (bet > bal) return i.reply({ content: `❌ Need **${balance.format(bet)}**, have **${balance.format(bal)}**`, ...EPHEMERAL });
  
  balance.subtract(userId, bet);
  const newGame = createGame(userId, bet);
  
  // Check for immediate blackjack
  if (isBlackjack(newGame.playerHand)) {
    newGame.finished = true;
    const { payout, message } = determineWinner(newGame);
    balance.add(userId, payout);
    
    if (payout > newGame.bet) {
      await announceWin(i.user.username, bet, payout, true);
    }
    
    return i.update({
      content: buildContent(newGame, userId, message, true),
      components: [buildControls(newGame)]
    });
  }
  
  await i.update({
    content: buildContent(newGame, userId, "🃏 **Blackjack!** Hit or Stand?"),
    components: [buildControls(newGame)]
  });
}

// ===== Router =====
async function onInteraction(i) {
  try {
    if (i.isChatInputCommand()) {
      if (i.channelId !== CHANNEL_ID) {
        return i.reply({ content: `❌ **Blackjack galima žaisti tik <#${CHANNEL_ID}>.**`, ...EPHEMERAL });
      }
      if (i.commandName === "blackjack" || i.commandName === "bj") return handleBlackjack(i);
    }
    
    if (i.isButton()) {
      const [, action] = i.customId.split(":");
      
      if (action === "hit") return handleHit(i);
      if (action === "stand") return handleStand(i);
      if (action === "doubledown") return handleDoubleDown(i);
      if (action === "again") return handleReplay(i, "again");
      if (action === "double") return handleReplay(i, "double");
      if (action === "half") return handleReplay(i, "half");
      if (action === "allin") return handleReplay(i, "allin");
    }
  } catch (e) {
    console.error("Blackjack error:", e);
    const r = i.replied || i.deferred ? i.followUp.bind(i) : i.reply.bind(i);
    await r({ content: "❌ Error", ...EPHEMERAL }).catch(() => {});
  }
}

module.exports = { onInteraction, setClient };