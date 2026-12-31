const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const AtmDraft = require('../models/AtmDraft');
const { config } = require('../config');
const { renderPreview } = require('./preview');
const { agentLabel, findTodaySessionsForUser, getEmployeeIds, sessionUrl } = require('./service');
const { buildStandalonePdsModal } = require('./sessionModals');
const { rememberPreview } = require('./supervision');
const { isCloudinaryEnabled } = require('../services/cloudinary');
const { ephemeralText, separator } = require('../utils/v2');
const { logAction } = require('../utils/logger');
const EMOJI = require('../emoji');

/** Message V2 : séparateur, container, séparateur. */
const v2 = (container) => ({
  flags: MessageFlags.IsComponentsV2,
  components: [separator(), container, separator()],
  allowedMentions: { parse: [] },
});

/** Choix du message de /atms. */
const MENU_CHOICES = [
  { label: 'Poster une session ATM', value: 'session', description: 'Sélectionne cette option si tu souhaites programmer une session ATM' },
  { label: 'Remplir un ATM uniquement', value: 'pds', description: 'Sélectionne cette option uniquement si tu remplis un seul ATM' },
];

/** Message de /atms : poster une session ATM ou remplir un ATM uniquement (remplissage unique sans session). */
function renderSessionAtmMenu() {
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('- **Que souhaites-tu faire ?**'))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('satm:menu')
          .setPlaceholder('Sélectionne ta réponse')
          .setMinValues(1)
          .setMaxValues(1)
          .addOptions(MENU_CHOICES),
      ),
    );
  const message = v2(container);
  return { ...message, flags: message.flags | MessageFlags.Ephemeral };
}

/**
 * Affiche l'aperçu de la session (brouillon réutilisé s'il existe), à la place du message de /atms
 * ou du message d'avertissement (« Poster quand même »).
 */
async function showPreview(interaction) {
  const owner = { guildId: interaction.guildId, userId: interaction.user.id };
  let draft = await AtmDraft.findOne(owner).sort({ createdAt: -1 });
  if (!draft) {
    draft = await AtmDraft.create(owner);
    logAction('BDD', `Création dans Session-ATM-Draft : brouillon ${draft._id} pour ${interaction.user.id}`);
  }
  const preview = renderPreview(draft, interaction.guild);

  if (interaction.isMessageComponent()) await interaction.update(preview);
  else await interaction.reply({ ...preview, flags: preview.flags | MessageFlags.Ephemeral });
  rememberPreview(interaction, draft);
}

/**
 * Message affiché avant l'aperçu quand le membre dirige / participe déjà à une session aujourd'hui
 * (avec « Poster quand même »).
 */
function renderBeforePreview(today) {
  const lines = [];
  for (const { session, leads } of today) {
    lines.push(
      leads
        ? `${EMOJI.CO_ATM} Tu diriges déjà une session aujourd'hui : ${sessionUrl(session)}`
        : `${EMOJI.AGENTS} Tu participes déjà à une session aujourd'hui : ${sessionUrl(session)}`,
    );
  }
  lines.push(
    '',
    'Tu peux quand même en poster une nouvelle avec le bouton ci-dessous, à une heure qui ne chevauche pas tes sessions (une session dure environ 1h30).',
  );

  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('atm:force')
          .setStyle(ButtonStyle.Primary)
          .setEmoji(EMOJI.BOUTON_NOUVELLE_SESSION)
          .setLabel('Poster quand même'),
      ),
    );
  return v2(container);
}

/**
 * « Poster une session ATM » : aperçu de la session ; si le membre dirige / participe déjà à une
 * session aujourd'hui, il en est d'abord informé.
 */
async function handlePlanSession(interaction) {
  const today = await findTodaySessionsForUser(interaction.guildId, interaction.user.id);
  if (today.length) return interaction.update(renderBeforePreview(today));
  return showPreview(interaction);
}

/**
 * « Remplir un ATM uniquement » (remplissage unique sans session) : modal (jusqu'à 3 agents parmi les employés, celui qui poste étant
 * le CO-ATM ; mallettes ; photo de l'ATM).
 */
async function handleStandalonePds(interaction) {
  if (!config.roles.employees) {
    return interaction.reply(
      ephemeralText(`${EMOJI.ERREUR} Le rôle employés n'est pas configuré (\`BOBCAT_EMPLOYEES_ROLE_ID\` dans le .env).`),
    );
  }
  if (!isCloudinaryEnabled()) {
    return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Cloudinary n'est pas configuré : impossible d'enregistrer la photo.`));
  }
  // Celui qui poste n'est pas dans la liste : il est le CO-ATM par défaut.
  const employees = getEmployeeIds(interaction.guild, [interaction.user.id]);
  const options = employees.map((userId) => ({ label: agentLabel(interaction.guild, userId), value: userId }));
  return interaction.showModal(buildStandalonePdsModal(options));
}

/** Choix dans la liste du message de /atms. */
async function handleSessionMenuSelect(interaction) {
  const [choice] = interaction.values;
  if (choice === 'pds') return handleStandalonePds(interaction);
  return handlePlanSession(interaction);
}

module.exports = { handleSessionMenuSelect, renderSessionAtmMenu, showPreview };
