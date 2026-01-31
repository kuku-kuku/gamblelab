const balance = require("./balance");

const EPHEMERAL = { flags: 64 };

function replySmart(i, payload) {
  if (i.deferred || i.replied) return i.editReply(payload);
  return i.reply(payload);
}

async function onInteraction(i) {
  if (!i.isChatInputCommand()) return;
  if (i.commandName !== "tip") return;

  const senderId = i.user.id;
  const target = i.options.getUser("user", true);
  const amountRaw = i.options.getString("amount", true);

  // ❌ No bots
  if (target.bot) {
    return replySmart(i, {
      content: "🤖 You can’t tip bots.",
      ...EPHEMERAL,
    });
  }

  // ❌ No self-tip
  if (target.id === senderId) {
    return replySmart(i, {
      content: "❌ You can’t tip yourself.",
      ...EPHEMERAL,
    });
  }

  const amount = balance.parse(amountRaw);
  if (!Number.isFinite(amount) || amount <= 0) {
    return replySmart(i, {
      content: "❌ Invalid amount. Example: `100`, `10k`, `1m`",
      ...EPHEMERAL,
    });
  }

  const senderBal = balance.get(senderId);
  if (amount > senderBal) {
    return replySmart(i, {
      content: `❌ You need **${balance.format(amount)}**, but you have **${balance.format(senderBal)}**.`,
      ...EPHEMERAL,
    });
  }

  // 💸 Transfer
  balance.subtract(senderId, amount);
  balance.add(target.id, amount);

  return replySmart(i, {
    content:
      `💸 **Tip sent!**\n` +
      `You sent **${balance.format(amount)}** to <@${target.id}>\n\n` +
      `💼 Your balance: **${balance.format(balance.get(senderId))}**`,
  });
}

module.exports = { onInteraction };
