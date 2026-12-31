const { ActionRowBuilder, ButtonStyle, ContainerBuilder, LabelBuilder, ModalBuilder, UserSelectMenuBuilder } = require('discord.js');
const Supervisor = require('../models/Supervisor');
const { separator } = require('../utils/v2');
const { gestionMessage } = require('./menu');
const { MAX_OPTIONS, button, buildDeleteModal, collator, section, text } = require('./ui');

const USERS_FIELD = 'membres';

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

/** « Ajouter un superviseur » : sélection d'un ou plusieurs membres. */
const buildAddSupervisorModal = (roleName) =>
  new ModalBuilder()
    .setCustomId('gsup:addsub')
    .setTitle('Ajouter un superviseur')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Membres')
        .setDescription(`Seuls les membres ayant le rôle « ${roleName} » sont ajoutés.`.slice(0, 100))
        .setUserSelectMenuComponent(
          new UserSelectMenuBuilder().setCustomId(USERS_FIELD).setPlaceholder('Sélectionne les membres').setMinValues(1).setMaxValues(MAX_OPTIONS),
        ),
    );

const buildDeleteSupervisorModal = (supervisors) =>
  buildDeleteModal({
    customId: 'gsup:delsub',
    title: 'Retirer des superviseurs',
    label: 'Superviseurs',
    options: supervisors.map((supervisor) => ({ label: supervisor.name, value: supervisor.id })),
  });

module.exports = { USERS_FIELD, buildAddSupervisorModal, buildDeleteSupervisorModal, getSupervisors, renderSupervisorPanel };
