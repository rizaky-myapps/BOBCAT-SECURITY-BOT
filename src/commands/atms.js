const { InteractionContextType, SlashCommandBuilder } = require('discord.js');
const { renderSessionAtmMenu } = require('../atm/sessionMenu');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('atms')
    .setDescription('Session ATM ou PDS spontanée')
    .setContexts(InteractionContextType.Guild),

  /** Message avec une liste : « Poster une session ATM » ou « Remplir un ATM uniquement » (PDS spontanée). */
  async execute(interaction) {
    return interaction.reply(renderSessionAtmMenu());
  },
};
