const { InteractionContextType, SlashCommandBuilder } = require('discord.js');
const { renderSessionAtmMenu } = require('../atm/sessionMenu');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('session-atm')
    .setDescription('Prévoir une session ATM ou faire une PDS spontanée')
    .setContexts(InteractionContextType.Guild),

  /** Message avec deux boutons : « PDS spontanée » et « Prévoir une session ATM ». */
  async execute(interaction) {
    return interaction.reply(renderSessionAtmMenu());
  },
};
