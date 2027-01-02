const {
  ActionRowBuilder,
  ButtonStyle,
  ContainerBuilder,
  LabelBuilder,
  ChannelType,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const SeparatorChannel = require('../models/SeparatorChannel');
const SeparatorText = require('../models/SeparatorText');
const { messageUrl } = require('./separatorJob');
const { separator, textMessage } = require('../utils/v2');
const { button, buildDeleteModal, collator, section, text, truncate } = require('./ui');
const { gestionMessage } = require('./menu');
const EMOJI = require('../emoji');

const KIND_FIELD = 'type';
const ID_FIELD = 'id';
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

/** Salon Discord (ou fil) par son identifiant, s'il existe encore et que le bot le voit. */
const fetchChannel = async (guild, channelId) =>
  guild.channels?.cache.get(channelId) ?? (await guild.client?.channels.fetch(channelId).catch(() => null)) ?? null;

/**
 * Salons et fils enregistrés, triés par nom (un salon supprimé de Discord est affiché par son identifiant).
 * kind : « salon » ou « fil » (enregistré à l'ajout, à défaut déduit du salon Discord).
 */
async function getSeparatorChannels(guild) {
  const entries = await SeparatorChannel.find({ guildId: guild.id });
  const channels = await Promise.all(
    entries.map(async (entry) => {
      const channel = await fetchChannel(guild, entry.channelId);
      const kind = entry.kind ?? (channel?.isThread?.() ? 'fil' : 'salon');
      return { id: entry.channelId, name: await channelName(guild, entry.channelId), kind, lastMessageId: entry.lastMessageId };
    }),
  );
  return channels.sort((a, b) => collator.compare(a.name, b.name));
}

/** Salon ou fil de la liste, avec le lien vers le dernier séparateur envoyé. */
const channelLine = (guildId, channel) =>
  `> - <#${channel.id}> : ${channel.lastMessageId ? messageUrl(guildId, channel.id, channel.lastMessageId) : 'aucun séparateur envoyé'}`;

/** Catégorie du panneau : « ### Salons » puis ses lignes (ou « Aucun salon enregistré. »). */
const category = (guildId, title, empty, channels) =>
  [`### ${title}`, ...(channels.length ? channels.map((channel) => channelLine(guildId, channel)) : [empty])].join('\n');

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
      text(
        [
          category(guild.id, 'Salons', 'Aucun salon enregistré.', channels.filter((channel) => channel.kind !== 'fil')),
          category(guild.id, 'Fils', 'Aucun fil enregistré.', channels.filter((channel) => channel.kind === 'fil')),
        ].join('\n'),
      ),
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

/** « Ajouter un salon » : « Salon » ou « Fil », puis son identifiant (ou son lien). */
const buildAddSeparatorModal = () =>
  new ModalBuilder()
    .setCustomId('sep:addsub')
    .setTitle('Ajouter un salon ou un fil')
    .addLabelComponents(
      new LabelBuilder().setLabel('Type').setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId(KIND_FIELD)
          .setPlaceholder('Salon ou fil')
          .addOptions({ label: 'Salon', value: 'salon', default: true }, { label: 'Fil', value: 'fil' }),
      ),
      new LabelBuilder()
        .setLabel('ID du salon ou du fil')
        .setDescription("Clic droit sur le salon (ou le fil) → « Copier l'identifiant ». Le lien marche aussi.")
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(ID_FIELD)
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('Ex. : 1234567890123456789')
            .setMaxLength(120),
        ),
    );

/** Nom des permissions vérifiées à l'ajout. */
const PERMISSION_NAMES = [
  [PermissionFlagsBits.ViewChannel, 'Voir le salon'],
  [PermissionFlagsBits.SendMessages, 'Envoyer des messages'],
  [PermissionFlagsBits.SendMessagesInThreads, 'Envoyer des messages dans les fils'],
  [PermissionFlagsBits.ReadMessageHistory, "Voir les anciens messages"],
  [PermissionFlagsBits.ManageThreads, 'Gérer les fils'],
];

/**
 * Permissions nécessaires au bot pour envoyer le séparateur : voir le salon, y écrire, lire le dernier message
 * (pour ne pas reposter le séparateur). Fil privé dont le bot n'est pas membre, ou fil verrouillé : « Gérer
 * les fils » pour le rejoindre ou le désarchiver.
 */
function requiredPermissions(channel) {
  if (!channel.isThread()) return [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory];
  const required = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.ReadMessageHistory];
  if ((channel.type === ChannelType.PrivateThread && !channel.joined) || channel.locked) required.push(PermissionFlagsBits.ManageThreads);
  return required;
}

/**
 * Salon ou fil à ajouter aux séparateurs, d'après le type choisi et l'identifiant (ou le lien) écrit : il doit
 * exister sur le serveur, correspondre au type, et le bot doit pouvoir le voir et y écrire.
 * @param {import('discord.js').Client} client
 * @param {string} guildId
 * @param {'salon'|'fil'} kind
 * @param {string} value
 * @returns {Promise<{ channel: import('discord.js').GuildTextBasedChannel } | { error: string }>}
 */
async function checkSeparatorChannel(client, guildId, kind, value) {
  const word = kind === 'fil' ? 'du fil' : 'du salon';
  // Identifiant seul, ou lien (le dernier identifiant du lien).
  const channelId = /(\d{17,20})\D*$/.exec(String(value ?? '').trim())?.[1];
  if (!channelId) return { error: `Écris l'identifiant ${word} (clic droit dessus → « Copier l'identifiant »).` };
  let channel = null;
  try {
    channel = await client.channels.fetch(channelId);
  } catch (error) {
    if (error.code === 50001) return { error: `Le bot ne voit pas <#${channelId}> : donne-lui la permission « Voir le salon ».` };
    if (error.code !== 10003) console.error(`[Séparateurs] Salon ${channelId} impossible à vérifier :`, error);
  }
  if (!channel || channel.guildId !== guildId) return { error: `Aucun salon ni fil \`${channelId}\` trouvé sur ce serveur.` };
  if (kind === 'fil' && !channel.isThread()) return { error: `<#${channelId}> n'est pas un fil : choisis « Salon ».` };
  if (kind !== 'fil' && channel.isThread()) return { error: `<#${channelId}> est un fil : choisis « Fil ».` };
  if (!channel.isTextBased()) return { error: `<#${channelId}> ne permet pas d'envoyer de messages (catégorie, forum…).` };
  const permissions = channel.permissionsFor(client.user);
  const missing = PERMISSION_NAMES.filter(([flag]) => requiredPermissions(channel).includes(flag) && !permissions?.has(flag)).map(([, name]) => `« ${name} »`);
  if (missing.length) {
    return { error: `Le bot n'a pas ${missing.length > 1 ? 'les permissions' : 'la permission'} ${missing.join(', ')} dans <#${channelId}>.` };
  }
  return { channel };
}

const buildDeleteSeparatorModal = (channels) =>
  buildDeleteModal({
    customId: 'sep:delsub',
    title: 'Retirer des salons ou des fils',
    label: 'Salons et fils',
    options: channels.map((channel) => ({ label: `${channel.kind === 'fil' ? 'Fil' : 'Salon'} · #${channel.name}`, value: channel.id })),
  });

module.exports = {
  ID_FIELD,
  KIND_FIELD,
  TEXT_FIELD,
  checkSeparatorChannel,
  buildAddSeparatorModal,
  buildDeleteSeparatorModal,
  buildSeparatorTextModal,
  getSeparatorChannels,
  getSeparatorText,
  renderSeparatorPanel,
  renderTestReport,
  testDeleteButton,
};
