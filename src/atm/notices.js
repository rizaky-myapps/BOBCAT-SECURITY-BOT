const AtmSession = require('../models/AtmSession');
const { logAction } = require('../utils/logger');

/*
 * Messages liés à une session (rappel 15 min avant, ping de dispatch, « Session ATM à dispatcher ») :
 * retenus sur la session, puis supprimés quand elle commence ou est annulée.
 */

/** Retient un message envoyé pour une session (il sera supprimé au lancement ou à l'annulation). */
async function rememberNotice(sessionId, message) {
  if (!message?.id) return;
  await AtmSession.updateOne({ _id: sessionId }, { $push: { notices: { channelId: message.channelId, messageId: message.id } } }).catch(
    (error) => console.error('[Sessions] Message de rappel non retenu :', error),
  );
}

/** Supprime les messages retenus d'une session (rappel, dispatch, « à dispatcher »). */
async function deleteSessionNotices(client, session) {
  const notices = session.notices ?? [];
  if (!notices.length) return;
  let deleted = 0;
  for (const { channelId, messageId } of notices) {
    try {
      const channel = await client.channels.fetch(channelId);
      await channel.messages.delete(messageId);
      deleted += 1;
    } catch (error) {
      // Message déjà supprimé ou salon inaccessible : rien d'autre à faire.
      if (error.code !== 10008) console.error(`[Sessions] Suppression du message ${messageId} impossible :`, error);
    }
  }
  await AtmSession.updateOne({ _id: session._id }, { $set: { notices: [] } }).catch(() => null);
  logAction('Session', `${deleted} message(s) de rappel / dispatch supprimé(s) pour la session ${session._id}`);
}

module.exports = { deleteSessionNotices, rememberNotice };
