const { ButtonBuilder, ButtonStyle, ChannelType } = require('discord.js');
const Patrol = require('../models/Patrol');
const { config } = require('../config');
const { formatClock } = require('./time');
const { textMessage } = require('../utils/v2');
const { logAction } = require('../utils/logger');
const EMOJI = require('../emoji');

const MINUTE = 60_000;

/** Heure de la dernière action sur la patrouille (historique), à défaut son lancement. */
const lastActionAt = (patrol) => patrol.history.at(-1)?.at ?? patrol.startedAt;

/** Lien du message de la patrouille. */
const patrolUrl = (patrol) => `https://discord.com/channels/${patrol.guildId}/${patrol.channelId}/${patrol.messageId}`;

/** Agents présents sur la patrouille (son créateur compris). */
const patrolMembers = (patrol) => [...new Set([patrol.creatorId, ...patrol.agents])];

/** Message du fil : ping des agents, « Oui, toujours en cours » / « Non, elle est finie ». */
function renderInactivityMessage(patrol, since) {
  const members = patrolMembers(patrol);
  const message = textMessage(
    [
      `## ${EMOJI.ATTENTION} Patrouille ${patrol.name} : toujours en cours ?`,
      `${members.map((userId) => `<@${userId}>`).join(' ')} Aucune action sur la patrouille depuis ${config.patrolInactivityMinutes} minutes (dernière à \`${formatClock(since)}\`). Est-elle toujours en cours ?`,
      `> **Patrouille :** ${patrolUrl(patrol)}`,
    ].join('\n'),
    {
      buttons: [
        new ButtonBuilder().setCustomId(`patrouille:alive:${patrol._id}`).setStyle(ButtonStyle.Success).setLabel('Oui, toujours en cours'),
        new ButtonBuilder().setCustomId(`patrouille:dead:${patrol._id}`).setStyle(ButtonStyle.Danger).setLabel('Non, elle est finie'),
      ],
    },
  );
  return { ...message, allowedMentions: { users: members } };
}

/** Fil privé de la patrouille (réutilisé s'il existe encore), avec ses agents. */
async function getInactivityThread(client, patrol) {
  let thread = patrol.inactivityThreadId ? await client.channels.fetch(patrol.inactivityThreadId).catch(() => null) : null;
  if (!thread) {
    const channel = await client.channels.fetch(patrol.channelId);
    thread = await channel.threads.create({
      name: `Patrouille ${patrol.name} : toujours en cours ?`,
      type: ChannelType.PrivateThread,
      invitable: false,
      autoArchiveDuration: 60,
    });
  }
  for (const userId of patrolMembers(patrol)) await thread.members.add(userId).catch(() => null);
  return thread;
}

/**
 * Patrouilles en cours sans aucune action depuis PATROL_INACTIVITY_MINUTES (.env, 45 par défaut) : dans un fil
 * privé, ping des agents pour demander si elles le sont toujours. Une seule demande par période sans action.
 */
async function checkInactivePatrols(client) {
  const limit = config.patrolInactivityMinutes * MINUTE;
  for (const patrol of await Patrol.find({ status: 'in_progress' })) {
    const since = lastActionAt(patrol);
    if (!patrol.channelId || !patrol.messageId || Date.now() - since.getTime() < limit) continue;
    if (patrol.inactivityRemindedAt && patrol.inactivityRemindedAt >= since) continue;
    // Marquée avant l'envoi : jamais deux demandes pour la même période, même en cas d'erreur.
    const { modifiedCount } = await Patrol.updateOne(
      { _id: patrol._id, status: 'in_progress', inactivityRemindedAt: patrol.inactivityRemindedAt },
      { $set: { inactivityRemindedAt: new Date() } },
    );
    if (!modifiedCount) continue;
    try {
      const thread = await getInactivityThread(client, patrol);
      await thread.send(renderInactivityMessage(patrol, since));
      if (thread.id !== patrol.inactivityThreadId) await Patrol.updateOne({ _id: patrol._id }, { $set: { inactivityThreadId: thread.id } });
      logAction('Patrouille', `${patrol.name} : aucune action depuis ${config.patrolInactivityMinutes} min, agents pingés dans le fil ${thread.id}`);
    } catch (error) {
      console.error(`[Patrouille] Fil « toujours en cours ? » impossible pour ${patrol.name} :`, error);
    }
  }
}

module.exports = { checkInactivePatrols, lastActionAt, renderInactivityMessage };
