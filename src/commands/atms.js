const { InteractionContextType, SlashCommandBuilder } = require('discord.js');
const { renderSessionAtmMenu } = require('../atm/sessionMenu');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('atms')
    .setDescription('Session ATM ou remplissage unique sans session')
    .setContexts(InteractionContextType.Guild),

  /** Message avec une liste : « Poster une session ATM » ou « Remplir un ATM uniquement » (remplissage unique sans session). */
  async execute(interaction) {
    return interaction.reply(renderSessionAtmMenu());
  },
};
