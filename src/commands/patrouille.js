const { InteractionContextType, SlashCommandBuilder } = require('discord.js');
const { config } = require('../config');
const { getAgentLists } = require('../patrouille/agents');
const { PATROL_NAMES, buildPatrolModal, getOpenPatrolsByMember, getUsedPatrolNames } = require('../patrouille/modal');
const { ephemeralText } = require('../utils/v2');
const EMOJI = require('../emoji');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('patrouille')
    .setDescription('Créer une patrouille')
    .setContexts(InteractionContextType.Guild),

  /**
   * Ouvre le modal : nom de la patrouille (sauf ceux des patrouilles en cours) et agents (employés ayant un
   * matricule, sauf l'émetteur).
   */
  async execute(interaction) {
    if (!config.roles.employees) {
      return interaction.reply(
        ephemeralText(`${EMOJI.ERREUR} Le rôle employés n'est pas configuré (\`BOBCAT_EMPLOYEES_ROLE_ID\` dans le .env).`),
      );
    }
    const own = (await getOpenPatrolsByMember(interaction.guildId)).get(interaction.user.id);
    if (own) {
      return interaction.reply(
        ephemeralText(`${EMOJI.ERREUR} Tu as déjà une patrouille ouverte (**${own.name}**) : tu ne peux pas en ouvrir une deuxième.`),
      );
    }
    const used = await getUsedPatrolNames(interaction.guildId);
    const names = PATROL_NAMES.filter((name) => !used.includes(name));
    if (!names.length) {
      return interaction.reply(
        ephemeralText(`${EMOJI.ERREUR} Tous les noms de patrouille sont utilisés par des patrouilles en cours : termine-en une d'abord.`),
      );
    }
    return interaction.showModal(buildPatrolModal(getAgentLists(interaction.guild, interaction.user.id), names));
  },
};
