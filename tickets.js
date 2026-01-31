// tickets.js
const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    PermissionsBitField,
    ChannelType,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    StringSelectMenuBuilder,
} = require("discord.js");

const balances = require("./balance");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// ====== CONFIG (your IDs) ======
const DEPOSIT_CHANNEL_ID = "1466744947754401884";
const WITHDRAW_CHANNEL_ID = "1466744963550416988";
const TICKETS_CATEGORY_ID = "1466746109899833567";
const FINANCE_ROLE_ID = "1466743317310996511";
// ===============================
// ===== AUDIT CONFIG =====
const AUDIT_CHANNEL_ID = "1466819421854240839";
const AUDIT_FILE = path.join(__dirname, "finance_audit.json");

// ===== AUDIT STORAGE =====
function loadAudit() {
    try {
        if (!fs.existsSync(AUDIT_FILE)) return [];
        return JSON.parse(fs.readFileSync(AUDIT_FILE, "utf8"));
    } catch {
        return [];
    }
}

function saveAudit(data) {
    fs.writeFileSync(AUDIT_FILE, JSON.stringify(data, null, 2));
}

function addAuditEvent(event) {
    const all = loadAudit();
    all.push(event);
    saveAudit(all);
}

const PANELS_FILE = path.join(__dirname, "panel_messages.json");

function loadPanelIds() {
    try {
        if (!fs.existsSync(PANELS_FILE)) return {};
        return JSON.parse(fs.readFileSync(PANELS_FILE, "utf8"));
    } catch {
        return {};
    }
}

function savePanelIds(data) {
    try {
        fs.writeFileSync(PANELS_FILE, JSON.stringify(data, null, 2));
    } catch (e) {
        console.error("Failed to save panel ids:", e);
    }
}

async function repostPanelAtBottom(guild, type) {
    try {
        const channelId = type === "deposit" ? DEPOSIT_CHANNEL_ID : WITHDRAW_CHANNEL_ID;
        const channel = await guild.channels.fetch(channelId);
        if (!channel || !channel.send) return;

        const store = loadPanelIds();
        const key = type === "deposit" ? "deposit_panel" : "withdraw_panel";
        const oldMsgId = store[key];

        // Delete old message
        if (oldMsgId) {
            const oldMsg = await channel.messages.fetch(oldMsgId).catch(() => null);
            if (oldMsg) await oldMsg.delete().catch(() => { });
        }

        // Create new panel at bottom
        if (type === "deposit") {
            const depEmbed = new EmbedBuilder()
                .setTitle("💳 Deposit")
                .setDescription(
                    "Click below to open a **deposit ticket**.\n" +
                    "Choose **method**, then enter **nickname + amount**.\n\n" +
                    "⚠️ Finance must **Accept** the ticket, then **Confirm** (adds balance) or **Cancel**."
                );

            const depRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId("t:deposit:start")
                    .setLabel("➕ Deposit")
                    .setStyle(ButtonStyle.Success)
            );

            const newMsg = await channel.send({ embeds: [depEmbed], components: [depRow] });
            store[key] = newMsg.id;
        } else {
            const wdEmbed = new EmbedBuilder()
                .setTitle("🏧 Withdraw")
                .setDescription(
                    "Click below to open a **withdraw ticket**.\n" +
                    "1) Enter amount (or withdraw all)\n" +
                    "2) Choose **Crypto** or **OSRS**\n" +
                    "✅ Withdrawal amount is removed from balance immediately (held)."
                );

            const wdRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId("t:withdraw:start")
                    .setLabel("➖ Withdraw")
                    .setStyle(ButtonStyle.Danger)
            );

            const newMsg = await channel.send({ embeds: [wdEmbed], components: [wdRow] });
            store[key] = newMsg.id;
        }

        savePanelIds(store);
    } catch (e) {
        console.error("Repost panel error:", e);
    }
}

async function upsertPanelMessage(channel, key, payload) {
    const store = loadPanelIds();
    const messageId = store[key];

    if (messageId) {
        const msg = await channel.messages.fetch(messageId).catch(() => null);
        if (msg) {
            await msg.edit(payload).catch(() => { });
            return msg;
        }
    }

    const newMsg = await channel.send(payload);
    store[key] = newMsg.id;
    savePanelIds(store);
    return newMsg;
}

// Build panel payloads (reusable)
function buildDepositPanelPayload() {
    const embed = new EmbedBuilder()
        .setTitle("💳 Deposit")
        .setDescription(
            "Click below to open a **deposit ticket**.\n" +
            "Choose **method**, then enter **nickname + amount**.\n\n" +
            "⚠️ Finance must **Accept** the ticket, then **Confirm** (adds balance) or **Cancel**."
        );

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("t:deposit:start")
            .setLabel("➕ Deposit")
            .setStyle(ButtonStyle.Success)
    );

    return { embeds: [embed], components: [row] };
}

function buildWithdrawPanelPayload() {
    const embed = new EmbedBuilder()
        .setTitle("🏧 Withdraw")
        .setDescription(
            "Click below to open a **withdraw ticket**.\n" +
            "1) Enter amount (or withdraw all)\n" +
            "2) Choose **Crypto** or **OSRS**\n" +
            "✅ Withdrawal amount is removed from balance immediately (held)."
        );

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("t:withdraw:start")
            .setLabel("➖ Withdraw")
            .setStyle(ButtonStyle.Danger)
    );

    return { embeds: [embed], components: [row] };
}

const CRYPTO_ADDRESSES = {
    BTC: "bc1q-example-btc-address-here",
    ETH: "0xExampleEthAddressHere",
    LTC: "ltc1q-example-ltc-address-here",
};

const SKRILL_INFO = "Skrill: example@skrill.com";
const EPHEMERAL = { flags: 64 };
const TICKET_CLOSE_DELAY_MS = 12000; // 12s, kad matytum "confirmed"

// ===== In-memory state =====
// withdrawDrafts: userId -> { amount, amountRaw, mode: "custom" | "all" }
const withdrawDrafts = new Map();

// withdrawHolds: channelId -> { userId, amount, amountRaw, claimedById: string|null, claimedByName: string|null }
const withdrawHolds = new Map();

// depositHolds: channelId -> { userId, amount, amountRaw, claimedById: string|null, claimedByName: string|null }
const depositHolds = new Map();

// ---------- balance helpers ----------
function adjustBalance(userId, delta) {
    if (typeof balances.add === "function") {
        balances.add(userId, delta);
        return;
    }
    const cur = Number(balances.get(userId) || 0);
    const next = cur + delta;
    if (typeof balances.set === "function") {
        balances.set(userId, next);
        return;
    }
    if (balances.balances && typeof balances.balances.set === "function") {
        balances.balances.set(userId, next);
        return;
    }
    throw new Error("Balance module missing add/set API");
}

function getBalance(userId) {
    return Number(balances.get(userId) || 0);
}

// ---------- helpers ----------
function ticketName(type, username) {
    const safe = (username || "user").toLowerCase().replace(/[^a-z0-9]/g, "");
    return `ticket-${type}-${safe}`.slice(0, 90);
}

function missingPermHint() {
    return (
        "❌ **Missing permissions to create ticket channels.**\n\n" +
        "Fix checklist:\n" +
        "1) Server Settings → Roles → **MinesBot** role → enable **Manage Channels**\n" +
        "2) 🎟️ TICKETS category → Permissions → add **MinesBot** role → allow **View Channel** + **Manage Channels**\n" +
        "3) Make sure MinesBot role is **above** roles that could block it"
    );
}

// Safe delayed delete (fix for interaction.channel null)
function deleteChannelLater(interaction, delayMs) {
    const channelId = interaction.channelId;
    setTimeout(async () => {
        const ch = await interaction.guild.channels.fetch(channelId).catch(() => null);
        if (!ch) return;
        ch.delete().catch(() => { });
    }, delayMs);
}

// ===== Deposit menus/modals =====
function buildDepositMethodMenu() {
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId("t:deposit:method")
            .setPlaceholder("Choose deposit method…")
            .addOptions(
                { label: "Crypto", value: "crypto", description: "BTC / ETH / LTC" },
                { label: "Skrill", value: "skrill", description: "Deposit via Skrill" },
                { label: "OSRS", value: "osrs", description: "Deposit via OSRS value/trade" }
            )
    );
}

function buildCryptoCoinMenu(customId) {
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(customId)
            .setPlaceholder("Choose coin…")
            .addOptions(
                { label: "BTC", value: "BTC" },
                { label: "ETH", value: "ETH" },
                { label: "LTC", value: "LTC" }
            )
    );
}

function depositDetailsModal({ method, coin }) {
    const title =
        method === "crypto"
            ? `Deposit (${coin})`
            : method === "skrill"
                ? "Deposit (Skrill)"
                : "Deposit (OSRS)";

    const modal = new ModalBuilder()
        .setCustomId(`t:deposit:details:${method}:${coin || "NA"}`)
        .setTitle(title);

    const nick = new TextInputBuilder()
        .setCustomId("nickname")
        .setLabel("Nickname (in-game / username)")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(32);

    const amount = new TextInputBuilder()
        .setCustomId("amount")
        .setLabel("Amount (e.g. 100, 10k, 1m)")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(20);

    modal.addComponents(
        new ActionRowBuilder().addComponents(nick),
        new ActionRowBuilder().addComponents(amount)
    );

    return modal;
}

// ===== Withdraw flow =====
function withdrawAmountModal(mode, balanceAmount) {
    const title =
        mode === "all"
            ? `Withdraw All (${balances.format(balanceAmount)})`
            : "Withdraw (Enter Amount)";
    const modal = new ModalBuilder()
        .setCustomId(`t:withdraw:amount:${mode}`)
        .setTitle(title);

    if (mode === "custom") {
        const amount = new TextInputBuilder()
            .setCustomId("amount")
            .setLabel("Amount (e.g. 100, 10k, 1m)")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(20);

        modal.addComponents(new ActionRowBuilder().addComponents(amount));
    }

    return modal;
}

function buildWithdrawMethodMenu() {
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId("t:withdraw:method")
            .setPlaceholder("Choose withdrawal method…")
            .addOptions(
                { label: "Crypto", value: "crypto", description: "Withdraw to BTC / ETH / LTC address" },
                { label: "OSRS", value: "osrs", description: "Withdraw via OSRS trade/value" }
            )
    );
}

function withdrawCryptoDetailsModal({ coin, amountShown }) {
    const modal = new ModalBuilder()
        .setCustomId(`t:withdraw:details:crypto:${coin}`)
        .setTitle(`Withdraw ${coin} (${amountShown})`);

    const wallet = new TextInputBuilder()
        .setCustomId("wallet")
        .setLabel(`${coin} Address / Wallet`)
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(200);

    modal.addComponents(new ActionRowBuilder().addComponents(wallet));
    return modal;
}

function withdrawOsrsDetailsModal({ amountShown }) {
    const modal = new ModalBuilder()
        .setCustomId(`t:withdraw:details:osrs:NA`)
        .setTitle(`Withdraw (OSRS) (${amountShown})`);

    const nick = new TextInputBuilder()
        .setCustomId("nickname")
        .setLabel("OSRS Nickname (for trade)")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(32);

    modal.addComponents(new ActionRowBuilder().addComponents(nick));
    return modal;
}

function withdrawChoiceRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("t:withdraw:all")
            .setLabel("Withdraw All")
            .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
            .setCustomId("t:withdraw:custom")
            .setLabel("Enter Amount")
            .setStyle(ButtonStyle.Secondary)
    );
}

async function sendAuditLog(guild, event) {
    try {
        const ch = await guild.channels.fetch(AUDIT_CHANNEL_ID).catch(() => null);
        if (!ch) return;

        const embed = new EmbedBuilder()
            .setTitle(`📒 Finance Audit — ${event.ticketType.toUpperCase()}`)
            .addFields(
                { name: "Action", value: event.action, inline: true },
                { name: "Handled by", value: `<@${event.staffId}> (${event.staffName})`, inline: true },
                { name: "Role", value: event.staffRole, inline: true },
                { name: "User", value: `<@${event.userId}>`, inline: true },
                { name: "Amount", value: event.amountShown, inline: true },
                { name: "Method", value: event.method || "—", inline: true },
                { name: "Ticket", value: event.channelId ? `<#${event.channelId}>` : "—", inline: true }
            )
            .setTimestamp(event.ts);

        // Color based on action
        if (event.action === "COMPLETED" || event.action === "CONFIRMED") {
            embed.setColor(0x00ff00); // Green
        } else if (event.action === "CANCELLED" || event.action === "CANCELLED_REFUND") {
            embed.setColor(0xff0000); // Red
        } else if (event.action === "ACCEPTED") {
            embed.setColor(0xffff00); // Yellow
        }

        await ch.send({ embeds: [embed] });
    } catch (e) {
        console.error("Audit log failed:", e);
    }
}

function audit(interaction, data) {
    const isAdmin = interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator);

    // Get staff member's display name or username
    const staffName = interaction.member?.displayName || interaction.user.globalName || interaction.user.username;

    const event = {
        id: crypto.randomUUID(),
        ts: new Date().toISOString(),
        guildId: interaction.guild.id,
        channelId: interaction.channel?.id || null,
        ticketType: data.ticketType,
        action: data.action,
        userId: data.userId,
        staffId: interaction.user.id,
        staffName: staffName,
        staffRole: isAdmin ? "ADMIN_OVERRIDE" : "FINANCE",
        amountShown: data.amountShown,
        method: data.method || null,
    };

    addAuditEvent(event);
    sendAuditLog(interaction.guild, event);
}

// ---------- panels ----------
async function postPanels(interaction) {
    if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator)) {
        return interaction.reply({ content: "❌ Admin only.", ...EPHEMERAL });
    }

    const depositCh = await interaction.guild.channels.fetch(DEPOSIT_CHANNEL_ID).catch(() => null);
    const withdrawCh = await interaction.guild.channels.fetch(WITHDRAW_CHANNEL_ID).catch(() => null);

    if (!depositCh || !withdrawCh) {
        return interaction.reply({
            content: "❌ Missing channel IDs. Check DEPOSIT_CHANNEL_ID / WITHDRAW_CHANNEL_ID in tickets.js",
            ...EPHEMERAL,
        });
    }

    await upsertPanelMessage(depositCh, "deposit_panel", buildDepositPanelPayload());
    await upsertPanelMessage(withdrawCh, "withdraw_panel", buildWithdrawPanelPayload());

    return interaction.reply({ content: "✅ Panels posted.", ...EPHEMERAL });
}

// ---------- core ticket creation ----------
async function createTicketChannel(guild, user, type) {
    const existing = guild.channels.cache.find(
        (c) =>
            c.type === ChannelType.GuildText &&
            c.parentId === TICKETS_CATEGORY_ID &&
            c.topic === `ticket:${type}:${user.id}`
    );
    if (existing) return { ok: true, already: true, channel: existing };

    const me = guild.members.me;
    if (me && !me.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
        return { ok: false, error: "perm" };
    }

    let channel;
    try {
        channel = await guild.channels.create({
            name: ticketName(type, user.username),
            type: ChannelType.GuildText,
            parent: TICKETS_CATEGORY_ID,
            topic: `ticket:${type}:${user.id}`,
            permissionOverwrites: [
                { id: guild.roles.everyone.id, deny: [PermissionsBitField.Flags.ViewChannel] },
                {
                    id: guild.members.me.id,
                    allow: [
                        PermissionsBitField.Flags.ViewChannel,
                        PermissionsBitField.Flags.SendMessages,
                        PermissionsBitField.Flags.ReadMessageHistory,
                        PermissionsBitField.Flags.ManageChannels,
                        PermissionsBitField.Flags.ManageMessages,
                    ],
                },
                {
                    id: user.id,
                    allow: [
                        PermissionsBitField.Flags.ViewChannel,
                        PermissionsBitField.Flags.SendMessages,
                        PermissionsBitField.Flags.ReadMessageHistory,
                    ],
                },
                {
                    id: FINANCE_ROLE_ID,
                    allow: [
                        PermissionsBitField.Flags.ViewChannel,
                        PermissionsBitField.Flags.SendMessages,
                        PermissionsBitField.Flags.ReadMessageHistory,
                        PermissionsBitField.Flags.ManageMessages,
                    ],
                },
            ],
        });
    } catch (err) {
        console.error("Ticket create failed:", err);
        return { ok: false, error: "create" };
    }

    return { ok: true, already: false, channel };
}

// ---------- close ----------
async function closeTicket(interaction) {
    const channel = interaction.channel;
    const topic = channel?.topic || "";
    const hasFinance = interaction.member?.roles?.cache?.has(FINANCE_ROLE_ID);
    const isOwner = topic.split(":")[2] === interaction.user.id;

    if (!hasFinance && !isOwner) {
        return interaction.reply({ content: "❌ You cannot close this ticket.", ...EPHEMERAL });
    }

    await interaction.reply({ content: "✅ Closing ticket...", ...EPHEMERAL });

    if (withdrawHolds.has(channel.id)) withdrawHolds.delete(channel.id);
    if (depositHolds.has(channel.id)) depositHolds.delete(channel.id);

    setTimeout(() => channel.delete().catch(() => { }), 1000);
}

// ---------- finance permission guard ----------
function ensureFinance(interaction) {
    const hasFinance = interaction.member?.roles?.cache?.has(FINANCE_ROLE_ID);
    const isAdmin = interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator);
    return hasFinance || isAdmin;
}

function ensureClaimOwner(interaction, claimedById) {
    const isAdmin = interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator);
    if (isAdmin) return true;
    return Boolean(claimedById) && interaction.user.id === claimedById;
}

function getTicketOwnerIdFromTopic(channel) {
    const topic = channel?.topic || "";
    const parts = topic.split(":");
    return parts.length >= 3 ? parts[2] : null;
}

function denySelfHandling(interaction) {
    const ownerId = getTicketOwnerIdFromTopic(interaction.channel);
    return ownerId && ownerId === interaction.user.id;
}

function requireClaimOwner(interaction, claimedById) {
    if (denySelfHandling(interaction)) return { ok: false, msg: "❌ You cannot handle your own ticket." };

    const isAdmin = interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator);
    if (isAdmin) return { ok: true };

    if (!claimedById) return { ok: false, msg: "❌ Must be accepted first." };
    if (interaction.user.id !== claimedById) {
        return { ok: false, msg: `❌ Only <@${claimedById}> can do this.` };
    }
    return { ok: true };
}

async function findTicketSummaryMessage(channel, kind) {
    const msgs = await channel.messages.fetch({ limit: 50 }).catch(() => null);
    if (!msgs) return null;

    const titleNeedle = kind === "deposit" ? "Deposit Ticket" : "Withdraw Ticket";

    const msg = msgs.find((m) => {
        if (!m.author || m.author.id !== channel.client.user.id) return false;
        const title = m.embeds?.[0]?.title || "";
        if (!title.includes(titleNeedle)) return false;
        return Array.isArray(m.components) && m.components.length > 0;
    });

    return msg || null;
}

function lockDepositRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("t:deposit:accept")
            .setLabel("✅ Accepted")
            .setStyle(ButtonStyle.Success)
            .setDisabled(true),
        new ButtonBuilder()
            .setCustomId("t:deposit:confirm:locked")
            .setLabel("✅ Confirm + Add Balance")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(true),
        new ButtonBuilder()
            .setCustomId("t:deposit:cancel:locked")
            .setLabel("❌ Cancel")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(true)
    );
}

function lockWithdrawRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("t:withdraw:accept")
            .setLabel("✅ Accepted")
            .setStyle(ButtonStyle.Success)
            .setDisabled(true),
        new ButtonBuilder()
            .setCustomId("t:withdraw:complete:locked")
            .setLabel("🏁 Complete")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(true),
        new ButtonBuilder()
            .setCustomId("t:withdraw:cancel:locked")
            .setLabel("❌ Cancel + Refund")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(true)
    );
}

function lockUserCancelRow(type) {
    const label = type === "withdraw" ? "❌ Cancel My Withdrawal" : "❌ Cancel My Deposit";
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`t:${type}:usercancel:locked`)
            .setLabel(label)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true)
    );
}

function updateStatusField(embed, statusText) {
    const fields = [...(embed.data.fields || [])];
    const idx = fields.findIndex((f) => f.name === "Status");
    if (idx !== -1) fields[idx] = { name: "Status", value: statusText, inline: true };
    embed.setFields(fields);
    return embed;
}

// ---------- withdraw summary + finance controls ----------
function buildWithdrawFinanceControls({ claimedById }) {
    const acceptDisabled = Boolean(claimedById);

    const completeId = claimedById ? `t:withdraw:complete:${claimedById}` : "t:withdraw:complete:none";
    const cancelId = claimedById ? `t:withdraw:cancel:${claimedById}` : "t:withdraw:cancel:none";

    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("t:withdraw:accept")
            .setLabel(acceptDisabled ? "✅ Accepted" : "✅ Accept")
            .setStyle(ButtonStyle.Success)
            .setDisabled(acceptDisabled),

        new ButtonBuilder()
            .setCustomId(completeId)
            .setLabel("🏁 Complete")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(!claimedById),

        new ButtonBuilder()
            .setCustomId(cancelId)
            .setLabel("❌ Cancel + Refund")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(!claimedById)
    );
}

async function postWithdrawSummary(channel, user, payload) {
    const shown = payload.amountRaw || balances.format(payload.amount);

    const embed = new EmbedBuilder()
        .setTitle("🏧 Withdraw Ticket")
        .addFields(
            { name: "User", value: `<@${user.id}>`, inline: true },
            { name: "Amount", value: `${shown}`, inline: true },
            { name: "Status", value: "🟡 Pending (funds held)", inline: true },
            { name: "Method", value: payload.method.toUpperCase(), inline: true }
        );

    if (payload.method === "crypto") {
        embed.addFields(
            { name: "Coin", value: payload.coin, inline: true },
            { name: "Wallet", value: `\`${payload.wallet}\``, inline: false }
        );
    } else if (payload.method === "osrs") {
        embed.addFields({ name: "OSRS Nickname", value: payload.nickname, inline: true });
        embed.addFields({
            name: "OSRS",
            value: "Finance staff will contact you inside this ticket for trade instructions.",
            inline: false,
        });
    }

    // User cancel button (only ticket owner can use)
    const userRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`t:withdraw:usercancel:${user.id}`)
            .setLabel("❌ Cancel My Withdrawal")
            .setStyle(ButtonStyle.Secondary)
    );

    const hold = withdrawHolds.get(channel.id);
    const financeRow = buildWithdrawFinanceControls({ claimedById: hold?.claimedById || null });

    await channel.send({
        content: `<@${user.id}> <@&${FINANCE_ROLE_ID}>`,
        embeds: [embed],
        components: [financeRow, userRow],
    });
}

// ---------- deposit summary + finance controls ----------
function buildDepositFinanceControls({ claimedById }) {
    const acceptDisabled = Boolean(claimedById);

    const confirmId = claimedById ? `t:deposit:confirm:${claimedById}` : "t:deposit:confirm:none";
    const cancelId = claimedById ? `t:deposit:cancel:${claimedById}` : "t:deposit:cancel:none";

    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("t:deposit:accept")
            .setLabel(acceptDisabled ? "✅ Accepted" : "✅ Accept")
            .setStyle(ButtonStyle.Success)
            .setDisabled(acceptDisabled),

        new ButtonBuilder()
            .setCustomId(confirmId)
            .setLabel("✅ Confirm + Add Balance")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(!claimedById),

        new ButtonBuilder()
            .setCustomId(cancelId)
            .setLabel("❌ Cancel")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(!claimedById)
    );
}

async function postDepositSummary(channel, user, { nickname, amount, amountRaw, method, coin }) {
    const shown = amountRaw || balances.format(amount);

    const embed = new EmbedBuilder()
        .setTitle("💳 Deposit Ticket")
        .addFields(
            { name: "User", value: `<@${user.id}>`, inline: true },
            { name: "Nickname", value: nickname, inline: true },
            { name: "Amount", value: `${shown}`, inline: true },
            { name: "Status", value: "🟡 Pending (needs finance confirmation)", inline: true },
            { name: "Method", value: method.toUpperCase(), inline: true }
        );

    if (method === "crypto") {
        embed.addFields(
            { name: "Coin", value: coin, inline: true },
            { name: "Address", value: `\`${CRYPTO_ADDRESSES[coin] || "TBD"}\``, inline: false }
        );
    } else if (method === "skrill") {
        embed.addFields({ name: "Skrill", value: SKRILL_INFO, inline: false });
    } else if (method === "osrs") {
        embed.addFields({
            name: "OSRS",
            value: "Finance staff will contact you inside this ticket for trade instructions.",
            inline: false,
        });
    }

    // User cancel button (only ticket owner can use)
    const userRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`t:deposit:usercancel:${user.id}`)
            .setLabel("❌ Cancel My Deposit")
            .setStyle(ButtonStyle.Secondary)
    );

    const hold = depositHolds.get(channel.id);
    const financeRow = buildDepositFinanceControls({ claimedById: hold?.claimedById || null });

    await channel.send({
        content: `<@${user.id}> <@&${FINANCE_ROLE_ID}>`,
        embeds: [embed],
        components: [financeRow, userRow],
    });
}

// ---------- finance actions: WITHDRAW ----------
async function financeAccept(interaction) {
    if (!ensureFinance(interaction)) return interaction.reply({ content: "❌ Finance only.", ...EPHEMERAL });
    if (denySelfHandling(interaction)) {
        return interaction.reply({ content: "❌ You cannot accept your own ticket.", ...EPHEMERAL });
    }

    const hold = withdrawHolds.get(interaction.channel.id);
    if (!hold) return interaction.reply({ content: "❌ No withdrawal hold found for this ticket.", ...EPHEMERAL });

    if (hold.claimedById) {
        return interaction.reply({ content: `✅ Already accepted by <@${hold.claimedById}>.`, ...EPHEMERAL });
    }

    // Store claimer info
    hold.claimedById = interaction.user.id;
    hold.claimedByName = interaction.member?.displayName || interaction.user.globalName || interaction.user.username;
    withdrawHolds.set(interaction.channel.id, hold);

    // NO audit on accept - only on complete/cancel

    await interaction.reply({ content: `✅ Accepted by <@${interaction.user.id}>.`, ...EPHEMERAL });

    const msg = await findTicketSummaryMessage(interaction.channel, "withdraw");
    if (msg) {
        const comps = msg.components?.map((r) => r) || [];
        const newRow = buildWithdrawFinanceControls({ claimedById: hold.claimedById });
        msg.edit({ components: [newRow, ...comps.slice(1)] }).catch(() => { });
    }
}

async function financeComplete(interaction) {
    if (!ensureFinance(interaction)) return interaction.reply({ content: "❌ Finance only.", ...EPHEMERAL });

    const parts = interaction.customId.split(":");
    const claimerId = parts[3];

    const hold = withdrawHolds.get(interaction.channel.id);
    if (!hold) return interaction.reply({ content: "❌ No withdrawal hold found for this ticket.", ...EPHEMERAL });

    const guard = requireClaimOwner(interaction, hold.claimedById);
    if (!guard.ok) return interaction.reply({ content: guard.msg, ...EPHEMERAL });

    // AUDIT on COMPLETE - includes finance member ID and name
    audit(interaction, {
        ticketType: "withdraw",
        action: "COMPLETED",
        userId: hold.userId,
        amountShown: hold.amountRaw || balances.format(hold.amount),
        method: "WITHDRAW",
    });

    // Send visible completion message
    await interaction.reply({
        content: `✅ **Withdrawal Completed!**\n\n` +
            `**Amount:** ${hold.amountRaw || balances.format(hold.amount)}\n` +
            `**User:** <@${hold.userId}>\n` +
            `**Processed by:** <@${interaction.user.id}>\n\n` +
            `🔒 This ticket will close in 12 seconds.`,
    });

    const msg = await findTicketSummaryMessage(interaction.channel, "withdraw");
    if (msg && msg.embeds?.[0]) {
        const embed = updateStatusField(EmbedBuilder.from(msg.embeds[0]), "✅ Completed");
        msg.edit({ embeds: [embed], components: [lockWithdrawRow(), lockUserCancelRow("withdraw")] }).catch(() => { });
    }

    withdrawHolds.delete(interaction.channel.id);
    deleteChannelLater(interaction, TICKET_CLOSE_DELAY_MS);
}

async function financeCancelRefund(interaction) {
    if (!ensureFinance(interaction)) return interaction.reply({ content: "❌ Finance only.", ...EPHEMERAL });

    const parts = interaction.customId.split(":");
    const claimerId = parts[3];

    const hold = withdrawHolds.get(interaction.channel.id);
    if (!hold) return interaction.reply({ content: "❌ No withdrawal hold found for this ticket.", ...EPHEMERAL });

    const guard = requireClaimOwner(interaction, hold.claimedById);
    if (!guard.ok) return interaction.reply({ content: guard.msg, ...EPHEMERAL });

    try {
        adjustBalance(hold.userId, hold.amount);
    } catch (e) {
        console.error("Refund failed:", e);
        return interaction.reply({ content: "❌ Refund failed (balance module issue).", ...EPHEMERAL });
    }

    const newBal = getBalance(hold.userId);

    // AUDIT on CANCEL - includes finance member ID and name
    audit(interaction, {
        ticketType: "withdraw",
        action: "CANCELLED_REFUND",
        userId: hold.userId,
        amountShown: hold.amountRaw || balances.format(hold.amount),
        method: "WITHDRAW",
    });

    // Send visible cancellation message
    await interaction.reply({
        content: `❌ **Withdrawal Cancelled & Refunded**\n\n` +
            `**Amount Refunded:** ${hold.amountRaw || balances.format(hold.amount)}\n` +
            `**User:** <@${hold.userId}>\n` +
            `**New Balance:** ${balances.format(newBal)}\n` +
            `**Cancelled by:** <@${interaction.user.id}>\n\n` +
            `🔒 This ticket will close in 12 seconds.`,
    });

    const msg = await findTicketSummaryMessage(interaction.channel, "withdraw");
    if (msg && msg.embeds?.[0]) {
        const embed = updateStatusField(EmbedBuilder.from(msg.embeds[0]), "❌ Cancelled + Refunded");
        msg.edit({ embeds: [embed], components: [lockWithdrawRow(), lockUserCancelRow("withdraw")] }).catch(() => { });
    }

    withdrawHolds.delete(interaction.channel.id);
    deleteChannelLater(interaction, TICKET_CLOSE_DELAY_MS);
}

// ---------- finance actions: DEPOSIT ----------
async function depositAccept(interaction) {
    if (!ensureFinance(interaction)) return interaction.reply({ content: "❌ Finance only.", ...EPHEMERAL });
    if (denySelfHandling(interaction)) {
        return interaction.reply({ content: "❌ You cannot accept your own ticket.", ...EPHEMERAL });
    }

    const hold = depositHolds.get(interaction.channel.id);
    if (!hold) return interaction.reply({ content: "❌ No deposit record found for this ticket.", ...EPHEMERAL });

    if (hold.claimedById) {
        return interaction.reply({ content: `✅ Already accepted by <@${hold.claimedById}>.`, ...EPHEMERAL });
    }

    // Store claimer info
    hold.claimedById = interaction.user.id;
    hold.claimedByName = interaction.member?.displayName || interaction.user.globalName || interaction.user.username;
    depositHolds.set(interaction.channel.id, hold);

    // NO audit on accept - only on confirm/cancel

    await interaction.reply({ content: `✅ Accepted by <@${interaction.user.id}>.`, ...EPHEMERAL });

    const msg = await findTicketSummaryMessage(interaction.channel, "deposit");
    if (msg) {
        const comps = msg.components?.map((r) => r) || [];
        const newRow = buildDepositFinanceControls({ claimedById: hold.claimedById });
        msg.edit({ components: [newRow, ...comps.slice(1)] }).catch(() => { });
    }
}

async function depositConfirm(interaction) {
    if (!ensureFinance(interaction)) return interaction.reply({ content: "❌ Finance only.", ...EPHEMERAL });

    const parts = interaction.customId.split(":");
    const claimerId = parts[3];

    const hold = depositHolds.get(interaction.channel.id);
    if (!hold) return interaction.reply({ content: "❌ No deposit record found for this ticket.", ...EPHEMERAL });

    const guard = requireClaimOwner(interaction, hold.claimedById);
    if (!guard.ok) return interaction.reply({ content: guard.msg, ...EPHEMERAL });

    try {
        adjustBalance(hold.userId, hold.amount);
    } catch (e) {
        console.error("Deposit confirm add balance failed:", e);
        return interaction.reply({ content: "❌ Failed to add balance (balance module issue).", ...EPHEMERAL });
    }

    const newBal = getBalance(hold.userId);

    // AUDIT on CONFIRM - includes finance member ID and name
    audit(interaction, {
        ticketType: "deposit",
        action: "CONFIRMED",
        userId: hold.userId,
        amountShown: hold.amountRaw || balances.format(hold.amount),
        method: hold.method === "crypto"
            ? `CRYPTO:${hold.coin || "?"}`
            : String(hold.method || "deposit").toUpperCase(),
    });

    // Send visible confirmation message
    await interaction.reply({
        content: `✅ **Deposit Confirmed!**\n\n` +
            `**Amount Added:** ${hold.amountRaw || balances.format(hold.amount)}\n` +
            `**User:** <@${hold.userId}>\n` +
            `**New Balance:** ${balances.format(newBal)}\n` +
            `**Processed by:** <@${interaction.user.id}>\n\n` +
            `🔒 This ticket will close in 12 seconds.`,
    });

    const msg = await findTicketSummaryMessage(interaction.channel, "deposit");
    if (msg && msg.embeds?.[0]) {
        const embed = updateStatusField(EmbedBuilder.from(msg.embeds[0]), "✅ Confirmed");
        msg.edit({ embeds: [embed], components: [lockDepositRow(), lockUserCancelRow("deposit")] }).catch(() => { });
    }

    depositHolds.delete(interaction.channel.id);
    deleteChannelLater(interaction, TICKET_CLOSE_DELAY_MS);
}

async function depositCancel(interaction) {
    if (!ensureFinance(interaction)) return interaction.reply({ content: "❌ Finance only.", ...EPHEMERAL });

    const parts = interaction.customId.split(":");
    const claimerId = parts[3];

    const hold = depositHolds.get(interaction.channel.id);
    if (!hold) return interaction.reply({ content: "❌ No deposit record found for this ticket.", ...EPHEMERAL });

    const guard = requireClaimOwner(interaction, hold.claimedById);
    if (!guard.ok) return interaction.reply({ content: guard.msg, ...EPHEMERAL });

    // AUDIT on CANCEL - includes finance member ID and name
    audit(interaction, {
        ticketType: "deposit",
        action: "CANCELLED",
        userId: hold.userId,
        amountShown: hold.amountRaw || balances.format(hold.amount),
        method: hold.method || "DEPOSIT",
    });

    // Send visible cancellation message
    await interaction.reply({
        content: `❌ **Deposit Cancelled**\n\n` +
            `**Amount:** ${hold.amountRaw || balances.format(hold.amount)}\n` +
            `**User:** <@${hold.userId}>\n` +
            `**Cancelled by:** <@${interaction.user.id}>\n\n` +
            `🔒 This ticket will close in 12 seconds.`,
    });

    const msg = await findTicketSummaryMessage(interaction.channel, "deposit");
    if (msg && msg.embeds?.[0]) {
        const embed = updateStatusField(EmbedBuilder.from(msg.embeds[0]), "❌ Cancelled");
        msg.edit({ embeds: [embed], components: [lockDepositRow(), lockUserCancelRow("deposit")] }).catch(() => { });
    }

    depositHolds.delete(interaction.channel.id);
    deleteChannelLater(interaction, TICKET_CLOSE_DELAY_MS);
}

// ---------- USER CANCEL (ticket owner cancels their own ticket) ----------
async function userCancelWithdraw(interaction) {
    const parts = interaction.customId.split(":");
    const ownerId = parts[3];

    // Only ticket owner can cancel
    if (interaction.user.id !== ownerId) {
        return interaction.reply({ content: "❌ Only the ticket owner can cancel this withdrawal.", ...EPHEMERAL });
    }

    const hold = withdrawHolds.get(interaction.channel.id);
    if (!hold) return interaction.reply({ content: "❌ No withdrawal hold found for this ticket.", ...EPHEMERAL });

    // Check if already claimed by finance - user can't cancel after finance accepts
    if (hold.claimedById) {
        return interaction.reply({ 
            content: `❌ This ticket has been accepted by finance. Please ask <@${hold.claimedById}> to cancel if needed.`, 
            ...EPHEMERAL 
        });
    }

    // Refund the user
    try {
        adjustBalance(hold.userId, hold.amount);
    } catch (e) {
        console.error("User cancel refund failed:", e);
        return interaction.reply({ content: "❌ Refund failed (balance module issue).", ...EPHEMERAL });
    }

    const newBal = getBalance(hold.userId);

    // Send visible cancellation message
    await interaction.reply({
        content: `❌ **Withdrawal Cancelled by User**\n\n` +
            `**Amount Refunded:** ${hold.amountRaw || balances.format(hold.amount)}\n` +
            `**User:** <@${hold.userId}>\n` +
            `**New Balance:** ${balances.format(newBal)}\n\n` +
            `🔒 This ticket will close in 12 seconds.`,
    });

    const msg = await findTicketSummaryMessage(interaction.channel, "withdraw");
    if (msg && msg.embeds?.[0]) {
        const embed = updateStatusField(EmbedBuilder.from(msg.embeds[0]), "❌ Cancelled by User");
        msg.edit({ embeds: [embed], components: [lockWithdrawRow(), lockUserCancelRow("withdraw")] }).catch(() => { });
    }

    withdrawHolds.delete(interaction.channel.id);
    deleteChannelLater(interaction, TICKET_CLOSE_DELAY_MS);
}

async function userCancelDeposit(interaction) {
    const parts = interaction.customId.split(":");
    const ownerId = parts[3];

    // Only ticket owner can cancel
    if (interaction.user.id !== ownerId) {
        return interaction.reply({ content: "❌ Only the ticket owner can cancel this deposit.", ...EPHEMERAL });
    }

    const hold = depositHolds.get(interaction.channel.id);
    if (!hold) return interaction.reply({ content: "❌ No deposit record found for this ticket.", ...EPHEMERAL });

    // Check if already claimed by finance - user can't cancel after finance accepts
    if (hold.claimedById) {
        return interaction.reply({ 
            content: `❌ This ticket has been accepted by finance. Please ask <@${hold.claimedById}> to cancel if needed.`, 
            ...EPHEMERAL 
        });
    }

    // Send visible cancellation message
    await interaction.reply({
        content: `❌ **Deposit Cancelled by User**\n\n` +
            `**Amount:** ${hold.amountRaw || balances.format(hold.amount)}\n` +
            `**User:** <@${hold.userId}>\n\n` +
            `🔒 This ticket will close in 12 seconds.`,
    });

    const msg = await findTicketSummaryMessage(interaction.channel, "deposit");
    if (msg && msg.embeds?.[0]) {
        const embed = updateStatusField(EmbedBuilder.from(msg.embeds[0]), "❌ Cancelled by User");
        msg.edit({ embeds: [embed], components: [lockDepositRow(), lockUserCancelRow("deposit")] }).catch(() => { });
    }

    depositHolds.delete(interaction.channel.id);
    deleteChannelLater(interaction, TICKET_CLOSE_DELAY_MS);
}

// ---------- router ----------
async function onInteraction(interaction) {
    // /setup
    if (interaction.isChatInputCommand() && interaction.commandName === "setup") {
        return postPanels(interaction);
    }

    // BUTTONS
    if (interaction.isButton()) {
        const id = interaction.customId;

        if (id === "t:deposit:start") {
            return interaction.reply({
                content: "Choose deposit method:",
                components: [buildDepositMethodMenu()],
                ...EPHEMERAL,
            });
        }

        if (id === "t:withdraw:start") {
            const bal = getBalance(interaction.user.id);
            return interaction.reply({
                content: `💰 Your balance: **${balances.format(bal)}**\nChoose:`,
                components: [withdrawChoiceRow()],
                ...EPHEMERAL,
            });
        }

        if (id === "t:withdraw:all") {
            const bal = getBalance(interaction.user.id);
            if (bal <= 0) return interaction.reply({ content: "❌ You have 0 balance.", ...EPHEMERAL });

            withdrawDrafts.set(interaction.user.id, {
                mode: "all",
                amount: bal,
                amountRaw: balances.format(bal),
            });

            return interaction.reply({
                content: "Choose withdrawal method:",
                components: [buildWithdrawMethodMenu()],
                ...EPHEMERAL,
            });
        }

        if (id === "t:withdraw:custom") {
            const bal = getBalance(interaction.user.id);
            if (bal <= 0) return interaction.reply({ content: "❌ You have 0 balance.", ...EPHEMERAL });
            return interaction.showModal(withdrawAmountModal("custom", bal));
        }

        // Withdraw finance buttons
        if (id === "t:withdraw:accept") return financeAccept(interaction);
        if (id.startsWith("t:withdraw:complete:")) return financeComplete(interaction);
        if (id.startsWith("t:withdraw:cancel:")) return financeCancelRefund(interaction);
        if (id.startsWith("t:withdraw:usercancel:")) return userCancelWithdraw(interaction);

        // Deposit finance buttons
        if (id === "t:deposit:accept") return depositAccept(interaction);
        if (id.startsWith("t:deposit:confirm:")) return depositConfirm(interaction);
        if (id.startsWith("t:deposit:cancel:")) return depositCancel(interaction);
        if (id.startsWith("t:deposit:usercancel:")) return userCancelDeposit(interaction);

        if (id === "t:close") return closeTicket(interaction);
    }

    // SELECT MENUS
    if (interaction.isStringSelectMenu()) {
        const id = interaction.customId;

        // Deposit
        if (id === "t:deposit:method") {
            const method = interaction.values[0];
            if (method === "crypto") {
                return interaction.update({
                    content: "Choose crypto coin:",
                    components: [buildCryptoCoinMenu("t:deposit:coin")],
                });
            }
            return interaction.showModal(depositDetailsModal({ method }));
        }

        if (id === "t:deposit:coin") {
            const coin = interaction.values[0];
            return interaction.showModal(depositDetailsModal({ method: "crypto", coin }));
        }

        // Withdraw
        if (id === "t:withdraw:method") {
            const method = interaction.values[0];
            const draft = withdrawDrafts.get(interaction.user.id);

            if (!draft || !Number.isFinite(draft.amount) || draft.amount <= 0) {
                return interaction.reply({ content: "❌ Withdraw session expired. Start again.", ...EPHEMERAL });
            }

            if (method === "crypto") {
                return interaction.update({
                    content: "Choose crypto coin:",
                    components: [buildCryptoCoinMenu("t:withdraw:coin")],
                });
            }

            return interaction.showModal(
                withdrawOsrsDetailsModal({ amountShown: draft.amountRaw || balances.format(draft.amount) })
            );
        }

        if (id === "t:withdraw:coin") {
            const coin = interaction.values[0];
            const draft = withdrawDrafts.get(interaction.user.id);

            if (!draft || !Number.isFinite(draft.amount) || draft.amount <= 0) {
                return interaction.reply({ content: "❌ Withdraw session expired. Start again.", ...EPHEMERAL });
            }

            return interaction.showModal(
                withdrawCryptoDetailsModal({
                    coin,
                    amountShown: draft.amountRaw || balances.format(draft.amount),
                })
            );
        }
    }

    // MODALS
    if (interaction.isModalSubmit()) {
        const id = interaction.customId;

        // Deposit modal
        if (id.startsWith("t:deposit:details:")) {
            await interaction.deferReply({ ephemeral: true }).catch(() => { });
            const parts = id.split(":");
            const method = parts[3];
            const coin = parts[4] && parts[4] !== "NA" ? parts[4] : null;

            const nickname = interaction.fields.getTextInputValue("nickname")?.trim();
            const amountRaw = interaction.fields.getTextInputValue("amount")?.trim();
            const amount = balances.parse(amountRaw);

            if (!nickname || nickname.length < 2) return interaction.editReply({ content: "❌ Nickname too short." });
            if (!Number.isFinite(amount) || amount <= 0) {
                return interaction.editReply({ content: "❌ Invalid amount. Example: 100, 10k, 1m" });
            }

            if (method === "crypto" && (!coin || !CRYPTO_ADDRESSES[coin])) {
                return interaction.editReply({ content: "❌ Invalid coin selection." });
            }

            const res = await createTicketChannel(interaction.guild, interaction.user, "deposit");
            if (!res.ok) {
                return interaction.editReply({
                    content: res.error === "perm" ? missingPermHint() : "❌ Failed to create ticket.",
                });
            }
            if (res.already) {
                return interaction.editReply({ content: `You already have an open **deposit** ticket: <#${res.channel.id}>` });
            }

            depositHolds.set(res.channel.id, {
                userId: interaction.user.id,
                amount,
                amountRaw,
                claimedById: null,
                claimedByName: null,
                method,
                coin: coin || null,
            });

            await postDepositSummary(res.channel, interaction.user, {
                nickname,
                amount,
                amountRaw,
                method,
                coin,
            }).catch((e) => console.error("postDepositSummary failed:", e));

            // Repost panel at bottom
            await repostPanelAtBottom(interaction.guild, "deposit");

            return interaction.editReply({ content: `✅ Deposit ticket created: <#${res.channel.id}>` });
        }

        // Withdraw: amount modal
        if (id === "t:withdraw:amount:custom") {
            await interaction.deferReply({ ephemeral: true }).catch(() => { });
            const amountRaw = interaction.fields.getTextInputValue("amount")?.trim();
            const amount = balances.parse(amountRaw);
            const bal = getBalance(interaction.user.id);

            if (!Number.isFinite(amount) || amount <= 0) {
                return interaction.editReply({ content: "❌ Invalid amount. Example: 100, 10k, 1m" });
            }
            if (amount > bal) {
                return interaction.editReply({ content: `❌ Not enough balance. You have **${balances.format(bal)}**.` });
            }

            withdrawDrafts.set(interaction.user.id, { mode: "custom", amount, amountRaw });

            return interaction.editReply({
                content: "Choose withdrawal method:",
                components: [buildWithdrawMethodMenu()],
            });
        }

        // Withdraw crypto details modal
        if (id.startsWith("t:withdraw:details:crypto:")) {
            await interaction.deferReply({ ephemeral: true }).catch(() => { });
            const coin = id.split(":")[4];
            const wallet = interaction.fields.getTextInputValue("wallet")?.trim();

            const draft = withdrawDrafts.get(interaction.user.id);
            if (!draft) return interaction.editReply({ content: "❌ Withdraw session expired. Start again." });

            const bal = getBalance(interaction.user.id);
            if (draft.amount > bal) {
                withdrawDrafts.delete(interaction.user.id);
                return interaction.editReply({ content: `❌ Not enough balance. You have **${balances.format(bal)}**.` });
            }
            if (!wallet || wallet.length < 6) {
                return interaction.editReply({ content: "❌ Invalid wallet/address." });
            }

            const res = await createTicketChannel(interaction.guild, interaction.user, "withdraw");
            if (!res.ok) {
                return interaction.editReply({
                    content: res.error === "perm" ? missingPermHint() : "❌ Failed to create ticket.",
                });
            }
            if (res.already) {
                withdrawDrafts.delete(interaction.user.id);
                return interaction.editReply({ content: `You already have an open **withdraw** ticket: <#${res.channel.id}>` });
            }

            // HOLD FUNDS IMMEDIATELY
            try {
                adjustBalance(interaction.user.id, -draft.amount);
            } catch (e) {
                console.error("Hold funds failed:", e);
                res.channel.delete().catch(() => { });
                withdrawDrafts.delete(interaction.user.id);
                return interaction.editReply({ content: "❌ Could not remove balance (balance module issue)." });
            }

            withdrawHolds.set(res.channel.id, {
                userId: interaction.user.id,
                amount: draft.amount,
                amountRaw: draft.amountRaw,
                claimedById: null,
                claimedByName: null,
            });

            await postWithdrawSummary(res.channel, interaction.user, {
                amount: draft.amount,
                amountRaw: draft.amountRaw,
                method: "crypto",
                coin,
                wallet,
            }).catch((e) => console.error("postWithdrawSummary failed:", e));

            withdrawDrafts.delete(interaction.user.id);

            // Repost panel at bottom
            await repostPanelAtBottom(interaction.guild, "withdraw");

            const newBal = getBalance(interaction.user.id);
            return interaction.editReply({
                content: `✅ Withdraw ticket created: <#${res.channel.id}>\n💰 New balance: **${balances.format(newBal)}**`,
            });
        }

        // Withdraw OSRS details modal
        if (id.startsWith("t:withdraw:details:osrs:")) {
            await interaction.deferReply({ ephemeral: true }).catch(() => { });
            const nickname = interaction.fields.getTextInputValue("nickname")?.trim();

            const draft = withdrawDrafts.get(interaction.user.id);
            if (!draft) return interaction.editReply({ content: "❌ Withdraw session expired. Start again." });

            const bal = getBalance(interaction.user.id);
            if (draft.amount > bal) {
                withdrawDrafts.delete(interaction.user.id);
                return interaction.editReply({ content: `❌ Not enough balance. You have **${balances.format(bal)}**.` });
            }
            if (!nickname || nickname.length < 2) return interaction.editReply({ content: "❌ Nickname too short." });

            const res = await createTicketChannel(interaction.guild, interaction.user, "withdraw");
            if (!res.ok) {
                return interaction.editReply({
                    content: res.error === "perm" ? missingPermHint() : "❌ Failed to create ticket.",
                });
            }
            if (res.already) {
                withdrawDrafts.delete(interaction.user.id);
                return interaction.editReply({ content: `You already have an open **withdraw** ticket: <#${res.channel.id}>` });
            }

            // HOLD FUNDS IMMEDIATELY
            try {
                adjustBalance(interaction.user.id, -draft.amount);
            } catch (e) {
                console.error("Hold funds failed:", e);
                res.channel.delete().catch(() => { });
                withdrawDrafts.delete(interaction.user.id);
                return interaction.editReply({ content: "❌ Could not remove balance (balance module issue)." });
            }

            withdrawHolds.set(res.channel.id, {
                userId: interaction.user.id,
                amount: draft.amount,
                amountRaw: draft.amountRaw,
                claimedById: null,
                claimedByName: null,
            });

            await postWithdrawSummary(res.channel, interaction.user, {
                amount: draft.amount,
                amountRaw: draft.amountRaw,
                method: "osrs",
                nickname,
            }).catch((e) => console.error("postWithdrawSummary failed:", e));

            withdrawDrafts.delete(interaction.user.id);

            // Repost panel at bottom
            await repostPanelAtBottom(interaction.guild, "withdraw");

            const newBal = getBalance(interaction.user.id);
            return interaction.editReply({
                content: `✅ Withdraw ticket created: <#${res.channel.id}>\n💰 New balance: **${balances.format(newBal)}**`,
            });
        }
    }
}

module.exports = { onInteraction };