require("dotenv").config();
const { REST, Routes, SlashCommandBuilder } = require("discord.js");

const commands = [
    new SlashCommandBuilder()
        .setName("balance")
        .setDescription("Check your balance"),

    new SlashCommandBuilder()
        .setName("mines")
        .setDescription("Start a Mines game")
        .addStringOption(opt =>
            opt.setName("bet")
                .setDescription("Bet amount (e.g. 100, 10k, 1m)")
                .setRequired(true)
        )
        .addIntegerOption(opt =>
            opt.setName("mines")
                .setDescription("How many mines (1-24)")
                .setRequired(true)
                .setMinValue(1)
                .setMaxValue(24)
        ),

    new SlashCommandBuilder()
        .setName("multipliers")
        .setDescription("Show multiplier table for mines")
        .addIntegerOption(opt =>
            opt.setName("mines")
                .setDescription("Number of mines")
                .setRequired(true)
                .setMinValue(1)
                .setMaxValue(24)
        ),

    new SlashCommandBuilder()
        .setName("flip")
        .setDescription("Coin flip - heads or tails")
        .addStringOption(opt =>
            opt.setName("bet")
                .setDescription("Bet amount (e.g. 100, 10k, 1m)")
                .setRequired(true)
        ),

    new SlashCommandBuilder()
        .setName("blackjack")
        .setDescription("Play Blackjack")
        .addStringOption(opt =>
            opt.setName("bet")
                .setDescription("Bet amount (e.g. 100, 10k, 1m)")
                .setRequired(true)
        ),

    new SlashCommandBuilder()
        .setName("addbalance")
        .setDescription("ADMIN: Add balance to a user")
        .addUserOption(opt =>
            opt.setName("user")
                .setDescription("User to add balance to")
                .setRequired(true)
        )
        .addIntegerOption(opt =>
            opt.setName("amount")
                .setDescription("Amount to add")
                .setRequired(true)
                .setMinValue(1)
        ),

    new SlashCommandBuilder()
        .setName("testcreate")
        .setDescription("ADMIN: test bot channel creation permission"),

    new SlashCommandBuilder()
        .setName("setup")
        .setDescription("ADMIN: Post Deposit/Withdraw ticket panels"),

    new SlashCommandBuilder()
        .setName("tip")
        .setDescription("Send balance to another user")
        .addUserOption(opt =>
            opt.setName("user")
                .setDescription("User to send balance to")
                .setRequired(true)
        )
        .addStringOption(opt =>
            opt.setName("amount")
                .setDescription("Amount to send (e.g. 100, 10k, 1m)")
                .setRequired(true)
        ),
].map(c => c.toJSON());

const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);

(async () => {
    try {
        console.log("⏳ Deploying slash commands...");

        await rest.put(
            Routes.applicationGuildCommands(process.env.APP_ID, process.env.GUILD_ID),
            { body: commands }
        );

        console.log("✅ Slash commands deployed");
    } catch (err) {
        console.error(err);
    }
})();