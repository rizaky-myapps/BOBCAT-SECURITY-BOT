const { InteractionContextType, SlashCommandBuilder } = require('discord.js');
const { config } = require('../config');
const { agentLabel, getEmployeeIds } = require('../atm/service');
const { buildStandalonePdsModal } = require('../atm/sessionModals');
const { isCloudinaryEnabled } = require('../services/cloudinary');
const { ephemeralText } = require('../utils/v2');
const EMOJI = require('../emoji');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('pds-atm')
    .setDescription('Faire une PDS ATM sans lancer de session')
    .setContexts(InteractionContextType.Guild),

  /** Ouvre le modal : 1 à 4 agents parmi les employés, nombre de mallettes, photo de l'ATM. */
  async execute(interaction) {
    if (!config.roles.employees) {
      return interaction.reply(
        ephemeralText(`${EMOJI.ERREUR} Le rôle employés n'est pas configuré (\`BOBCAT_EMPLOYEES_ROLE_ID\` dans le .env).`),
      );
    }
    if (!isCloudinaryEnabled()) {
      return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Cloudinary n'est pas configuré : impossible d'enregistrer la photo.`));
    }
    const employees = getEmployeeIds(interaction.guild);
    if (!employees.length) return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Aucun membre n'a le rôle employés.`));
    const options = employees.map((userId) => ({ label: agentLabel(interaction.guild, userId), value: userId }));
    return interaction.showModal(buildStandalonePdsModal(options));
  },
};
