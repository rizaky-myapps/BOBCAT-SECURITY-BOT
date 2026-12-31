const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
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

/** Texte sur une ligne, sans accent grave (affiché entre accents graves). */
const inline = (value) => value.replace(/`/g, "'").replace(/\s*\n\s*/g, ' ');

/**
 * Passage sur un lieu : temps passé (ou « En cours... ») ; raison du dépassement s'il y en a une. Les heures
 * d'arrivée et de départ sont dans l'historique (👁️).
 */
function visitLines(visit) {
  const place = `${visit.emoji ? `${visit.emoji} ` : ''}**${visit.name}**`;
  const time = visit.leftAt ? formatDuration(visit.leftAt - visit.arrivedAt) : 'En cours...';
  const lines = [`> - ${place} • \`${time}\``];
  if (visit.reason) lines.push(`>   -# \`Raison : ${inline(visit.reason)}\``);
  return lines;
}

const gap = () => new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small);

/**
 * Boutons de gestion de la patrouille en cours (null une fois terminée) :
 * - sur un lieu : « Quitter le lieu », « Modifier le lieu en cours » ;
 * - sinon : « Ajouter un lieu » ;
 * - « Modifier un lieu terminé » dès qu'un lieu a été quitté (erreur sur une heure), seulement hors lieu en cours
 *   (pour ne pas le confondre avec « Modifier le lieu en cours ») ;
 * - « Annuler la patrouille » (aucune entreprise) ou « Terminer la patrouille ».
 */
function patrolButtons(patrol) {
  if (patrol.status !== 'in_progress') return null;
  const id = String(patrol._id);
  const button = (action, style, label) => new ButtonBuilder().setCustomId(`patrouille:${action}:${id}`).setStyle(style).setLabel(label);
  const inPlace = Boolean(currentVisit(patrol));
  const buttons = inPlace
    ? [button('leave', ButtonStyle.Primary, 'Quitter le lieu'), button('edit', ButtonStyle.Secondary, 'Modifier le lieu en cours')]
    : [button('add', ButtonStyle.Success, 'Ajouter un lieu')];
  if (!inPlace && patrol.visits.some((visit) => visit.leftAt)) buttons.push(button('fix', ButtonStyle.Secondary, 'Modifier un lieu terminé'));
  buttons.push(
    patrol.visits.length ? button('end', ButtonStyle.Danger, 'Terminer la patrouille') : button('cancel', ButtonStyle.Danger, 'Annuler la patrouille'),
  );
  return new ActionRowBuilder().addComponents(buttons);
}

/**
 * Message de la patrouille dans le salon PDS patrouille : nom, date, début / fin, agents présents (celui qui a
 * lancé la patrouille en premier), entreprises visitées, 👁️ (historique) et, tant qu'elle est en cours, ses boutons de gestion.
 */
function renderPatrolMessage(guild, patrol) {
  const others = patrol.agents.filter((userId) => userId !== patrol.creatorId).sort((a, b) => rank(guild, a) - rank(guild, b));
  const agents = [patrol.creatorId, ...others];

  // 👁️ (historique) en haut à droite, en face du nom de la patrouille ; même une fois terminée.
  const title = new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# PATROUILLE - ${patrol.name}`))
    .setButtonAccessory(
      new ButtonBuilder().setCustomId(`patrouille:details:${patrol._id}`).setStyle(ButtonStyle.Secondary).setEmoji(EMOJI.BOUTON_DETAILS_PATROUILLE),
    );
  const container = new ContainerBuilder()
    .addSectionComponents(title)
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

  const row = patrolButtons(patrol);
  const components = [separator(), container, ...(row ? [new ContainerBuilder().addActionRowComponents(row)] : []), separator()];
  return { flags: MessageFlags.IsComponentsV2, components, allowedMentions: { parse: [] } };
}

module.exports = { currentVisit, fetchPatrolChannel, renderPatrolMessage };
