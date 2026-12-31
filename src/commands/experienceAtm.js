const { InteractionContextType, LabelBuilder, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder } = require('discord.js');
const { config } = require('../config');
const { getExperiencedIds, isExperienceLoaded, markExperienced, unmarkExperienced } = require('../atm/experience');
const { getEmployeeIds } = require('../atm/service');
const { truncate } = require('../gestion/ui');
const { ephemeralText } = require('../utils/v2');
const { logAction, who } = require('../utils/logger');
const { logChange } = require('../utils/logs');
const EMOJI = require('../emoji');

/*
 * Commande TEMPORAIRE /experience-atm : référencer les membres qui ont déjà fait une session ATM avant le bot
 * (les autres ont le logo 🆕). Pour la retirer : supprimer ce fichier, ses lignes dans src/commands/index.js et
 * src/interactions/index.js (« exp:save »), ou la désactiver dans config.json.
 */

/** Listes du modal (25 employés par liste, 5 listes au maximum). */
const FIELDS = Array.from({ length: 5 }, (_, i) => `experience_${i + 1}`);
const MAX_EMPLOYEES = 25 * FIELDS.length;

const NOT_LOADED = `${EMOJI.ERREUR} La liste n'est pas encore chargée : réessaie dans un instant.`;

/**
 * Modal : employés ayant déjà fait une session ATM (cochés) ; les autres ont le logo 🆕.
 * @param {{ label: string, value: string, default: boolean }[]} employees
 */
function buildExperienceModal(employees) {
  const chunks = [];
  for (let i = 0; i < employees.length; i += 25) chunks.push(employees.slice(i, i + 25));
  const modal = new ModalBuilder().setCustomId('exp:save').setTitle('Expérience ATM');
  chunks.forEach((chunk, i) => {
    const label = new LabelBuilder()
      .setLabel(chunks.length > 1 ? `Ont déjà fait une session ATM (${i + 1}/${chunks.length})` : 'Ont déjà fait une session ATM')
      .setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId(FIELDS[i])
          .setPlaceholder('Sélectionne les agents')
          .setRequired(false)
          .setMinValues(0)
          .setMaxValues(chunk.length)
          .addOptions(chunk.map((option) => ({ ...option, label: truncate(option.label, 100) }))),
      );
    if (i === 0) label.setDescription(`Cochés : déjà fait. Les autres ont le logo ${EMOJI.plain.NOUVEAU} jusqu'à leur première session.`);
    modal.addLabelComponents(label);
  });
  return modal;
}

/**
 * Enregistre la liste : cochés ajoutés, décochés retirés (seulement parmi les employés affichés dans le modal).
 * Les sessions déjà terminées gardent leur 🆕.
 */
async function handleExperienceModal(interaction) {
  if (!isExperienceLoaded()) return interaction.reply(ephemeralText(NOT_LOADED));
  const shown = getEmployeeIds(interaction.guild).slice(0, MAX_EMPLOYEES);
  const selected = FIELDS.flatMap((id) => interaction.fields.fields.get(id)?.values ?? []).filter((userId) => shown.includes(userId));
  const added = await markExperienced(interaction.guildId, selected, 'manuel');
  const removed = await unmarkExperienced(interaction.guildId, shown.filter((userId) => !selected.includes(userId)));
  logAction('Expérience ATM', `Liste modifiée par ${who(interaction)} : ${added.length} ajouté(s), ${removed.length} retiré(s)`);
  if (added.length || removed.length) {
    const mentions = (ids) => ids.map((userId) => `<@${userId}>`).join(', ');
    logChange(interaction, 'a modifié la liste Expérience ATM', [
      ...(added.length ? [`> **Ajouté(s) :** ${mentions(added)}`] : []),
      ...(removed.length ? [`> **Retiré(s) :** ${mentions(removed)}`] : []),
    ]);
  }
  return interaction.reply(
    ephemeralText(
      [
        `${EMOJI.SUCCES} **Expérience ATM mise à jour** : ${added.length} ajouté(s), ${removed.length} retiré(s).`,
        `${getExperiencedIds(interaction.guildId).length} membre(s) ont déjà fait une session ATM ; les autres ont le logo ${EMOJI.NOUVEAU}.`,
      ].join('\n'),
    ),
  );
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('experience-atm')
    .setDescription('Temporaire : membres ayant déjà fait une session ATM (sans logo 🆕)')
    .setContexts(InteractionContextType.Guild),

  /** Ouvre le modal : employés cochés = ont déjà fait une session ATM. */
  async execute(interaction) {
    if (!config.roles.employees) {
      return interaction.reply(
        ephemeralText(`${EMOJI.ERREUR} Le rôle employés n'est pas configuré (\`BOBCAT_EMPLOYEES_ROLE_ID\` dans le .env).`),
      );
    }
    if (!isExperienceLoaded()) return interaction.reply(ephemeralText(NOT_LOADED));
    const employees = getEmployeeIds(interaction.guild);
    if (!employees.length) return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Aucun membre n'a le rôle employés.`));
    const experienced = new Set(getExperiencedIds(interaction.guildId));
    const options = employees.slice(0, MAX_EMPLOYEES).map((userId) => {
      const member = interaction.guild.members.cache.get(userId);
      return { label: member?.displayName ?? userId, value: userId, default: experienced.has(userId) };
    });
    return interaction.showModal(buildExperienceModal(options));
  },

  handleExperienceModal,
};
