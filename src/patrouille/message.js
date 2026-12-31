const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} = require('discord.js');
const { config } = require('../config');
const { formatAgentName } = require('../atm/pds');
const { getMatricule } = require('./agents');
const { formatClock, formatDuration } = require('./time');
const { toUnix } = require('../utils/date');
const { separator } = require('../utils/v2');
const EMOJI = require('../emoji');

/** Salon PDS patrouille (BOBCAT_PDS_PATROUILLE_CHANNEL_ID). */
async function fetchPatrolChannel(client) {
  const channelId = config.channels.pdsPatrouille;
  if (!channelId) throw new Error("le salon PDS patrouille n'est pas configuré (`BOBCAT_PDS_PATROUILLE_CHANNEL_ID` dans le .env)");
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased() || !channel.isSendable?.()) {
    throw new Error(`le salon PDS patrouille (${channelId}) est introuvable ou inaccessible au bot`);
  }
  return channel;
}

/** Ordre des agents : le 69 en premier, puis par matricule (comme dans le modal). */
const rank = (guild, userId) => {
  const member = guild.members.cache.get(userId);
  const matricule = member ? getMatricule(member) : null;
  if (matricule === null) return Infinity;
  return matricule === 69 ? 1 : matricule;
};

/** Agent présent : « [[22] • Yvick Waler](lien du profil) », à défaut sa mention. */
const agentLine = (guild, userId) => {
  const member = guild.members.cache.get(userId);
  return member ? `> - [${formatAgentName(member.displayName)}](https://discord.com/users/${userId})` : `> - <@${userId}>`;
};

/** Lieu en cours (pas encore quitté), ou null. */
const currentVisit = (patrol) => patrol.visits.find((visit) => !visit.leftAt) ?? null;

/** Passage sur un lieu : arrivée → départ (ou « En cours... ») et temps passé ; raison du dépassement s'il y en a une. */
function visitLines(visit) {
  const place = `${visit.emoji ? `${visit.emoji} ` : ''}**${visit.name}**`;
  const time = visit.leftAt
    ? `\`${formatClock(visit.arrivedAt)}\` → \`${formatClock(visit.leftAt)}\` • \`${formatDuration(visit.leftAt - visit.arrivedAt)}\``
    : `\`${formatClock(visit.arrivedAt)}\` → \`En cours...\``;
  const lines = [`> - ${place} • ${time}`];
  if (visit.reason) lines.push(`>   - **Raison du dépassement :** ${visit.reason}`);
  return lines;
}

const gap = () => new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small);

/**
 * Boutons de la patrouille :
 * - sur un lieu : « Quitter le lieu », « Modifier le lieu en cours », « Terminer la patrouille » ;
 * - sinon : « Ajouter un lieu », puis « Annuler la patrouille » (aucune entreprise) ou « Terminer la patrouille » ;
 * - toujours, même terminée : 👁️ (détails de tout ce qui a été fait).
 */
function patrolButtons(patrol) {
  const id = String(patrol._id);
  const button = (action, style, label) => new ButtonBuilder().setCustomId(`patrouille:${action}:${id}`).setStyle(style).setLabel(label);
  const details = new ButtonBuilder()
    .setCustomId(`patrouille:details:${id}`)
    .setStyle(ButtonStyle.Secondary)
    .setEmoji(EMOJI.BOUTON_DETAILS_PATROUILLE);
  if (patrol.status !== 'in_progress') return new ActionRowBuilder().addComponents(details);
  const end = patrol.visits.length
    ? button('end', ButtonStyle.Danger, 'Terminer la patrouille')
    : button('cancel', ButtonStyle.Danger, 'Annuler la patrouille');
  const buttons = currentVisit(patrol)
    ? [button('leave', ButtonStyle.Primary, 'Quitter le lieu'), button('edit', ButtonStyle.Secondary, 'Modifier le lieu en cours'), end]
    : [button('add', ButtonStyle.Success, 'Ajouter un lieu'), end];
  return new ActionRowBuilder().addComponents(...buttons, details);
}

/**
 * Message de la patrouille dans le salon PDS patrouille : nom, date, début / fin, agents présents (celui qui a
 * lancé la patrouille en premier), entreprises visitées, boutons de gestion tant qu'elle est en cours, et 👁️.
 */
function renderPatrolMessage(guild, patrol) {
  const others = patrol.agents.filter((userId) => userId !== patrol.creatorId).sort((a, b) => rank(guild, a) - rank(guild, b));
  const agents = [patrol.creatorId, ...others];

  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# PATROUILLE - ${patrol.name}`))
    .addSeparatorComponents(gap())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          `> **Date :** <t:${toUnix(patrol.startedAt)}:d>`,
          `> **Début :** \`${formatClock(patrol.startedAt)}\``,
          `> **Fin :** \`${patrol.endedAt ? formatClock(patrol.endedAt) : 'En cours...'}\``,
        ].join('\n'),
      ),
    )
    .addSeparatorComponents(gap())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(['- **__AGENTS PRÉSENTS :__**', ...agents.map((userId) => agentLine(guild, userId))].join('\n')),
    )
    .addSeparatorComponents(gap())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          '- **__LISTE DES ENTREPRISES :__**',
          ...(patrol.visits.length ? patrol.visits.flatMap(visitLines) : ['> -# Aucun lieu pour le moment']),
        ].join('\n'),
      ),
    );

  const components = [separator(), container, new ContainerBuilder().addActionRowComponents(patrolButtons(patrol)), separator()];
  return { flags: MessageFlags.IsComponentsV2, components, allowedMentions: { parse: [] } };
}

module.exports = { currentVisit, fetchPatrolChannel, renderPatrolMessage };
