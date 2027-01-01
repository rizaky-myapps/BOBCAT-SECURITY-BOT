const {
  ActionRowBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const SeparatorChannel = require('../models/SeparatorChannel');
const SeparatorText = require('../models/SeparatorText');
const { messageUrl } = require('./separatorJob');
const { separator, textMessage } = require('../utils/v2');
const { MAX_OPTIONS, button, buildDeleteModal, collator, section, text, truncate } = require('./ui');
const { gestionMessage } = require('./menu');
const EMOJI = require('../emoji');

const CHANNELS_FIELD = 'salons';
const KIND_FIELD = 'type';
const THREAD_FIELD = 'fil';
const TEXT_FIELD = 'texte';
const MAX_TEXT_LENGTH = 2000;
/** Longueur du texte affiché dans le panneau (le texte complet est dans le modal « Choisir le texte »). */
const PREVIEW_LENGTH = 1500;

/** Texte envoyé chaque dimanche ('' s'il n'est pas encore choisi). */
const getSeparatorText = async (guildId) => (await SeparatorText.findOne({ guildId }))?.text ?? '';

/** Nom affiché : « salon », ou « salon › fil » pour un fil (l'identifiant si le salon n'existe plus). */
async function channelName(guild, channelId) {
  const channel = guild.channels?.cache.get(channelId) ?? (await guild.client?.channels.fetch(channelId).catch(() => null));
  if (!channel) return channelId;
  return channel.isThread?.() && channel.parent ? `${channel.parent.name} › ${channel.name}` : channel.name;
}

/** Salons et fils enregistrés, triés par nom (un salon supprimé de Discord est affiché par son identifiant). */
async function getSeparatorChannels(guild) {
  const entries = await SeparatorChannel.find({ guildId: guild.id });
  const channels = await Promise.all(
    entries.map(async (entry) => ({ id: entry.channelId, name: await channelName(guild, entry.channelId), lastMessageId: entry.lastMessageId })),
  );
  return channels.sort((a, b) => collator.compare(a.name, b.name));
}

/** Salon de la liste, avec le lien vers le dernier séparateur envoyé. */
const channelLine = (guildId, channel) =>
  `> - <#${channel.id}> : ${channel.lastMessageId ? messageUrl(guildId, channel.id, channel.lastMessageId) : 'aucun séparateur envoyé'}`;

/**
 * Panneau « Séparateurs » : salons où le bot doit envoyer un message tous les dimanches à 23:59:59
 * et texte de ce message (« Choisir le texte »).
 */
async function renderSeparatorPanel(guild) {
  const channels = await getSeparatorChannels(guild);
  const message = await getSeparatorText(guild.id);
  const container = new ContainerBuilder()
    .addSectionComponents(
      section(
        '## Séparateurs\nSalons (ou fils de salon) dans lesquels le bot doit envoyer un message tous les dimanches à 23:59:59.',
        button('sep:add', 'Ajouter un salon', ButtonStyle.Success),
      ),
    )
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(
      text(channels.length ? channels.map((channel) => channelLine(guild.id, channel)).join('\n') : 'Aucun salon enregistré.'),
    )
    .addSeparatorComponents(separator())
    .addSectionComponents(
      section(
        `### Texte envoyé\n${message ? truncate(message, PREVIEW_LENGTH) : 'Aucun texte choisi.'}`,
        button('sep:text', 'Choisir le texte'),
      ),
    )
    .addSeparatorComponents(separator())
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        button('sep:del', 'Retirer un salon', ButtonStyle.Danger).setDisabled(!channels.length),
        button('sep:test', 'Tester les séparateurs', ButtonStyle.Primary).setDisabled(!channels.length),
      ),
    );
  return gestionMessage('sep', container);
}

/** Bouton « Supprimer les séparateurs de test » (rapport du test). */
const testDeleteButton = () => button('sep:testdel', 'Supprimer les séparateurs de test', ButtonStyle.Danger);

/** Ligne du rapport de test pour un salon. */
function testReportLine({ channelId, status, url, error }) {
  switch (status) {
    case 'sent':
      return `> ${EMOJI.SUCCES} <#${channelId}> : reçu — ${url}`;
    case 'missing':
      return `> ${EMOJI.ERREUR} <#${channelId}> : non reçu — salon introuvable ou inaccessible au bot`;
    default:
      return `> ${EMOJI.ERREUR} <#${channelId}> : non reçu — ${error ?? 'erreur inconnue'}`;
  }
}

/**
 * Rapport de « Tester les séparateurs » (remplace le message de chargement) : salons ayant reçu le séparateur ou
 * non, et bouton « Supprimer les séparateurs de test » si au moins un salon l'a reçu.
 */
function renderTestReport(report) {
  if (!report.length) return textMessage(`${EMOJI.INFO} Aucun salon dans la liste des séparateurs.`);
  if (report.every((entry) => entry.status === 'no_text')) {
    return textMessage(`${EMOJI.ERREUR} Aucun texte choisi (bouton « Choisir le texte ») : rien n'a été envoyé.`);
  }
  const received = report.filter((entry) => entry.status === 'sent').length;
  const content = [
    '## Test des séparateurs',
    ...report.map(testReportLine),
    `-# ${report.length} salon(s) : ${received} reçu(s), ${report.length - received} non reçu(s).`,
  ].join('\n');
  return textMessage(content, { buttons: received ? [testDeleteButton()] : [] });
}

/** « Choisir le texte » : texte envoyé chaque dimanche (pré-rempli avec le texte actuel). */
function buildSeparatorTextModal(current) {
  const input = new TextInputBuilder()
    .setCustomId(TEXT_FIELD)
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(MAX_TEXT_LENGTH)
    .setRequired(true);
  if (current) input.setValue(current);
  return new ModalBuilder()
    .setCustomId('sep:textsub')
    .setTitle('Texte des séparateurs')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Texte')
        .setDescription('Envoyé tous les dimanches à 23:59:59 dans les salons de la liste.')
        .setTextInputComponent(input),
    );
}

/**
 * « Ajouter un salon » : « Salon » (un ou plusieurs salons textuels dans la liste) ou « Fil » (identifiant du fil
 * écrit dans la zone de texte).
 */
const buildAddSeparatorModal = () =>
  new ModalBuilder()
    .setCustomId('sep:addsub')
    .setTitle('Ajouter un salon ou un fil')
    .addLabelComponents(
      new LabelBuilder().setLabel('Ajouter :').setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId(KIND_FIELD)
          .setPlaceholder('Salon ou fil')
          .addOptions({ label: 'Salon', value: 'salon', default: true }, { label: 'Fil', value: 'fil' }),
      ),
      new LabelBuilder()
        .setLabel('Salons')
        .setDescription('Si tu as choisi « Salon ».')
        .setChannelSelectMenuComponent(
          new ChannelSelectMenuBuilder()
            .setCustomId(CHANNELS_FIELD)
            .setPlaceholder('Sélectionne les salons')
            .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false)
            .setMinValues(0)
            .setMaxValues(MAX_OPTIONS),
        ),
      new LabelBuilder()
        .setLabel('ID du fil')
        .setDescription("Si tu as choisi « Fil » : clic droit sur le fil → « Copier l'identifiant du fil ».")
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(THREAD_FIELD)
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('Ex. : 1234567890123456789')
            .setMaxLength(120)
            .setRequired(false),
        ),
    );

const buildDeleteSeparatorModal = (channels) =>
  buildDeleteModal({
    customId: 'sep:delsub',
    title: 'Retirer des salons',
    label: 'Salons',
    options: channels.map((channel) => ({ label: `#${channel.name}`, value: channel.id })),
  });

module.exports = {
  CHANNELS_FIELD,
  KIND_FIELD,
  TEXT_FIELD,
  THREAD_FIELD,
  buildAddSeparatorModal,
  buildDeleteSeparatorModal,
  buildSeparatorTextModal,
  getSeparatorChannels,
  getSeparatorText,
  renderSeparatorPanel,
  renderTestReport,
  testDeleteButton,
};
