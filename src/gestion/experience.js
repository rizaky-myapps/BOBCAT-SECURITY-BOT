const { LabelBuilder, ModalBuilder, StringSelectMenuBuilder } = require('discord.js');
const EMOJI = require('../emoji');
const { truncate } = require('./ui');

/** Listes du modal (25 employés par liste, 5 listes au maximum). */
const FIELDS = Array.from({ length: 5 }, (_, i) => `experience_${i + 1}`);
const MAX_EMPLOYEES = 25 * FIELDS.length;

/**
 * Modal « Expérience ATM » de /gestion : employés ayant déjà fait une session ATM (cochés) ; les autres ont le
 * logo 🆕. Ceux qui terminent une session sont ajoutés automatiquement.
 * @param {{ label: string, value: string, default: boolean }[]} employees
 */
function buildExperienceModal(employees) {
  const shown = employees.slice(0, MAX_EMPLOYEES);
  const chunks = [];
  for (let i = 0; i < shown.length; i += 25) chunks.push(shown.slice(i, i + 25));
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

/** Employés cochés dans le modal. */
const getExperienceSelection = (interaction) => FIELDS.flatMap((id) => interaction.fields.fields.get(id)?.values ?? []);

module.exports = { MAX_EMPLOYEES, buildExperienceModal, getExperienceSelection };
