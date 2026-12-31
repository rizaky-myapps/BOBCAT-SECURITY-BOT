const { ApplicationCommandType, ContextMenuCommandBuilder, InteractionContextType } = require('discord.js');
const { findPatrolByMessage } = require('../patrouille/store');
const { reopenPatrol } = require('../interactions/patrouille');
const { ephemeralText } = require('../utils/v2');
const EMOJI = require('../emoji');

module.exports = {
  /** Clic droit sur le message d'une patrouille → Applications → « Réouvrir la patrouille ». */
  data: new ContextMenuCommandBuilder()
    .setName('Réouvrir la patrouille')
    .setType(ApplicationCommandType.Message)
    .setContexts(InteractionContextType.Guild),

  /**
   * Réouvre une patrouille terminée : elle repasse en cours et ses boutons de gestion sont réaffichés.
   * Agents de la patrouille et direction.
   * @param {import('discord.js').MessageContextMenuCommandInteraction} interaction
   */
  async execute(interaction) {
    const patrol = await findPatrolByMessage(interaction.targetId);
    if (!patrol) return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Ce message n'est pas une patrouille.`));
    return reopenPatrol(interaction, String(patrol._id));
  },
};
