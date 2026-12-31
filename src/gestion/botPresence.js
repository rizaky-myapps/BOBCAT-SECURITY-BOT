const {
  ActionRowBuilder,
  ActivityType,
  ContainerBuilder,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const BotPresence = require('../models/BotPresence');
const { separator } = require('../utils/v2');
const { button, section, text } = require('./ui');
const { gestionMessage } = require('./menu');
const EMOJI = require('../emoji');

const FIELDS = { type: 'type', text: 'texte' };
const MAX_ACTIVITY_LENGTH = 128;

/** Statuts du bot. */
const STATUS_CHOICES = [
  { value: 'online', label: 'En ligne', emoji: EMOJI.STATUT_EN_LIGNE },
  { value: 'idle', label: 'Inactif', emoji: EMOJI.STATUT_INACTIF },
  { value: 'dnd', label: 'Ne pas déranger', emoji: EMOJI.STATUT_NE_PAS_DERANGER },
  { value: 'invisible', label: 'Invisible (apparaît hors ligne)', emoji: EMOJI.STATUT_INVISIBLE },
];

/** Types d'activité : texte affiché avant celui de l'activité (« Regarde les patrouilles »). */
const ACTIVITY_CHOICES = [
  { value: 'none', label: 'Aucune activité' },
  { value: String(ActivityType.Playing), label: 'Joue à', prefix: 'Joue à' },
  { value: String(ActivityType.Watching), label: 'Regarde', prefix: 'Regarde' },
  { value: String(ActivityType.Listening), label: 'Écoute', prefix: 'Écoute' },
  { value: String(ActivityType.Competing), label: 'Participe à', prefix: 'Participe à' },
  { value: String(ActivityType.Custom), label: 'Statut personnalisé (texte seul)', prefix: '' },
];

/** Réglages enregistrés (gardés en mémoire pour les reconnexions). */
let cached = null;

const toSettings = (doc) => ({
  status: doc?.status ?? 'online',
  activityType: doc?.activityType ?? null,
  activityText: doc?.activityText ?? null,
});

async function getPresenceSettings() {
  cached = toSettings(await BotPresence.findOne({}));
  return cached;
}

/** Enregistre les réglages (seuls les champs donnés changent) et les renvoie. */
async function savePresenceSettings(changes) {
  cached = toSettings(await BotPresence.findOneAndUpdate({}, { $set: changes }, { upsert: true, new: true }));
  return cached;
}

/** Statut affiché (« 🟢 En ligne »). */
const statusLabel = (status) => {
  const choice = STATUS_CHOICES.find((c) => c.value === status) ?? STATUS_CHOICES[0];
  return `${choice.emoji} ${choice.label}`;
};

/** Activité affichée (« Regarde **les patrouilles** »), ou null s'il n'y en a pas. */
function activityLabel({ activityType, activityText }) {
  if (activityType === null || !activityText) return null;
  const prefix = ACTIVITY_CHOICES.find((c) => c.value === String(activityType))?.prefix;
  return prefix ? `${prefix} **${activityText}**` : `**${activityText}**`;
}

/** Statut et activité appliqués au bot. */
function applyPresence(client, settings) {
  const { status, activityType, activityText } = settings;
  client.user?.setPresence({
    status,
    activities: activityType !== null && activityText ? [{ type: activityType, name: activityText }] : [],
  });
}

/** À chaque (re)connexion à Discord : statut et activité enregistrés (en mémoire si la base est injoignable). */
async function applySavedPresence(client) {
  let settings = cached;
  try {
    settings = await getPresenceSettings();
  } catch (error) {
    if (!settings) throw error;
  }
  applyPresence(client, settings);
}

/** Panneau « Statut du bot » : statut (liste) et activité (« Modifier l'activité »). */
async function renderBotPresencePanel() {
  const settings = await getPresenceSettings();
  const status = new StringSelectMenuBuilder()
    .setCustomId('gbot:status')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(STATUS_CHOICES.map((choice) => ({ ...choice, default: choice.value === settings.status })));
  const container = new ContainerBuilder()
    .addTextDisplayComponents(text('## Statut du bot\nStatut et activité affichés sous le nom du bot.'))
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(text('### Statut'))
    .addActionRowComponents(new ActionRowBuilder().addComponents(status))
    .addSeparatorComponents(separator())
    .addSectionComponents(
      section(`### Activité\n${activityLabel(settings) ?? 'Aucune activité.'}`, button('gbot:activity', "Modifier l'activité")),
    );
  return gestionMessage('bot', container);
}

/** « Modifier l'activité » : type et texte (pré-remplis avec l'activité actuelle). */
function buildActivityModal(settings) {
  const current = settings.activityType === null ? 'none' : String(settings.activityType);
  const input = new TextInputBuilder()
    .setCustomId(FIELDS.text)
    .setStyle(TextInputStyle.Short)
    .setMaxLength(MAX_ACTIVITY_LENGTH)
    .setRequired(false);
  if (settings.activityText) input.setValue(settings.activityText);
  return new ModalBuilder()
    .setCustomId('gbot:activitysub')
    .setTitle('Activité du bot')
    .addLabelComponents(
      new LabelBuilder().setLabel("Type d'activité").setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId(FIELDS.type)
          .setMinValues(1)
          .setMaxValues(1)
          .addOptions(ACTIVITY_CHOICES.map(({ value, label }) => ({ value, label, default: value === current }))),
      ),
      new LabelBuilder()
        .setLabel('Texte')
        .setDescription("Ex. : les patrouilles → « Regarde les patrouilles ». Inutile avec « Aucune activité ».")
        .setTextInputComponent(input),
    );
}

/** Réponses du modal « Modifier l'activité » → { values } ou { error }. */
function readActivityFields(fields) {
  const [type] = fields.getStringSelectValues(FIELDS.type);
  const value = fields.getTextInputValue(FIELDS.text).replace(/\s+/g, ' ').trim();
  if (!ACTIVITY_CHOICES.some((choice) => choice.value === type)) return { error: `${EMOJI.ERREUR} Réponses invalides, réessaie.` };
  if (type === 'none') return { values: { activityType: null, activityText: null } };
  if (!value) return { error: `${EMOJI.ERREUR} Indique le texte de l'activité (ou choisis « Aucune activité »).` };
  return { values: { activityType: Number(type), activityText: value } };
}

module.exports = {
  STATUS_CHOICES,
  activityLabel,
  applyPresence,
  applySavedPresence,
  buildActivityModal,
  getPresenceSettings,
  readActivityFields,
  renderBotPresencePanel,
  savePresenceSettings,
  statusLabel,
};
