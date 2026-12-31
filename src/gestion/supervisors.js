const { ActionRowBuilder, ButtonStyle, ContainerBuilder, LabelBuilder, ModalBuilder, StringSelectMenuBuilder } = require('discord.js');
const Supervisor = require('../models/Supervisor');
const { separator } = require('../utils/v2');
const { gestionMessage } = require('./menu');
const { MAX_OPTIONS, button, buildDeleteModal, collator, section, text, truncate } = require('./ui');

/** Listes du modal « Ajouter un superviseur » (5 listes de 25 au maximum). */
const ADD_FIELDS = Array.from({ length: 5 }, (_, i) => `membres_${i + 1}`);

/** Superviseurs enregistrés, triés par nom (nom enregistré si le membre a quitté le serveur). */
async function getSupervisors(guild) {
  const entries = await Supervisor.find({ guildId: guild.id });
  return entries
    .map((entry) => ({ id: entry.userId, name: guild.members.cache.get(entry.userId)?.displayName ?? (entry.name || entry.userId) }))
    .sort((a, b) => collator.compare(a.name, b.name));
}

/** Panneau « Superviseurs ATM » : membres proposés dans « Choix du superviseur » de /atms. */
async function renderSupervisorPanel(guild) {
  const supervisors = await getSupervisors(guild);
  const container = new ContainerBuilder()
    .addSectionComponents(
      section(
        '## Superviseurs ATM\nMembres proposés comme superviseurs d’une session ATM (rôle CO ATM obligatoire).',
        button('gsup:add', 'Ajouter un superviseur', ButtonStyle.Success),
      ),
    )
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(
      text(supervisors.length ? supervisors.map((supervisor) => `> - <@${supervisor.id}>`).join('\n') : 'Aucun superviseur enregistré.'),
    )
    .addSeparatorComponents(separator())
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(button('gsup:del', 'Retirer un superviseur', ButtonStyle.Danger).setDisabled(!supervisors.length)),
    );
  return gestionMessage('sup', container);
}

/** Membres ayant le rôle CO ATM qui ne sont pas encore superviseurs (sans les bots), triés par nom. */
async function getSupervisorCandidates(guild, role) {
  const current = new Set((await Supervisor.find({ guildId: guild.id })).map((entry) => entry.userId));
  return [...role.members.filter((member) => !member.user.bot && !current.has(member.id)).values()].sort((a, b) =>
    collator.compare(a.displayName, b.displayName),
  );
}

/**
 * « Ajouter un superviseur » : seuls les membres ayant le rôle CO ATM (et pas encore superviseurs) sont proposés,
 * dans une ou plusieurs listes de 25.
 * @param {import('discord.js').GuildMember[]} candidates
 * @param {string} roleName
 */
function buildAddSupervisorModal(candidates, roleName) {
  const chunks = [];
  for (let i = 0; i < Math.min(candidates.length, MAX_OPTIONS * ADD_FIELDS.length); i += MAX_OPTIONS) {
    chunks.push(candidates.slice(i, i + MAX_OPTIONS));
  }
  const modal = new ModalBuilder().setCustomId('gsup:addsub').setTitle('Ajouter un superviseur');
  chunks.forEach((chunk, i) => {
    const label = new LabelBuilder()
      .setLabel(chunks.length > 1 ? `Membres (${i + 1}/${chunks.length})` : 'Membres')
      .setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId(ADD_FIELDS[i])
          .setPlaceholder('Sélectionne les membres')
          .setRequired(chunks.length === 1)
          .setMinValues(chunks.length === 1 ? 1 : 0)
          .setMaxValues(chunk.length)
          .addOptions(
            chunk.map((member) => ({
              label: truncate(member.displayName, 100),
              value: member.id,
              description: truncate(`@${member.user.username}`, 100),
            })),
          ),
      );
    if (i === 0) label.setDescription(truncate(`Membres ayant le rôle « ${roleName} » qui ne sont pas encore superviseurs.`, 100));
    modal.addLabelComponents(label);
  });
  return modal;
}

/** Membres choisis dans les listes du modal « Ajouter un superviseur ». */
const getAddSelection = (interaction) => [...new Set(ADD_FIELDS.flatMap((id) => interaction.fields.fields.get(id)?.values ?? []))];

const buildDeleteSupervisorModal = (supervisors) =>
  buildDeleteModal({
    customId: 'gsup:delsub',
    title: 'Retirer des superviseurs',
    label: 'Superviseurs',
    options: supervisors.map((supervisor) => ({ label: supervisor.name, value: supervisor.id })),
  });

module.exports = {
  buildAddSupervisorModal,
  buildDeleteSupervisorModal,
  getAddSelection,
  getSupervisorCandidates,
  getSupervisors,
  renderSupervisorPanel,
};
