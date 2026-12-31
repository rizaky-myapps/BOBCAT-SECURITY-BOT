const { InteractionContextType, SlashCommandBuilder } = require('discord.js');
const { renderGestionMenu } = require('../gestion/menu');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('gestion')
    .setDescription('Lieux de patrouille, superviseurs ATM, véhicules et séparateurs de semaine')
    .setContexts(InteractionContextType.Guild),

  /** Affiche le message de gestion (5 boutons). */
  async execute(interaction) {
    return interaction.reply(renderGestionMenu());
  },
};
