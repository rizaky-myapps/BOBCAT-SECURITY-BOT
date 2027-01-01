const SeparatorChannel = require('../models/SeparatorChannel');
const SeparatorText = require('../models/SeparatorText');
const { config } = require('../config');
const { isDatabaseConnected } = require('../database/mongoose');
const { formatDate, formatDateTime, parseDateTime } = require('../utils/date');
const { logAction } = require('../utils/logger');
const { isStartupDone, setStartupFact } = require('../utils/startup');
const { PRIORITY, enqueue } = require('../utils/queue');

/** Envoi tous les dimanches à 23:59:59 (fuseau du .env). */
const SEND_DAY = 0; // dimanche
const SEND_TIME = '23:59';
const SEND_SECONDS = 59;

/** Prochain dimanche 23:59:59 (heure locale) strictement après `from`. */
function getNextSendTime(from = Date.now()) {
  const [day, month, year] = formatDate(new Date(from), config.timezone).split('/').map(Number);
  for (let i = 0; i <= 7; i++) {
    // Date calendaire à midi UTC : pas de décalage possible avec les changements d'heure.
    const date = new Date(Date.UTC(year, month - 1, day + i, 12));
    if (date.getUTCDay() !== SEND_DAY) continue;
    const pad = (n) => String(n).padStart(2, '0');
    const local = `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} ${SEND_TIME}`;
    const time = parseDateTime(local, config.timezone).getTime() + SEND_SECONDS * 1000;
    if (time > from) return new Date(time);
  }
  return null;
}

/** Lien vers un message. */
const messageUrl = (guildId, channelId, messageId) => `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;

/**
 * Fil de salon : désarchivé s'il l'est (Discord archive les fils inactifs), et rejoint si c'est un fil privé
 * dont le bot n'est pas membre (il faut alors la permission « Gérer les fils »).
 * @param {import('discord.js').ThreadChannel} thread
 */
async function prepareThread(thread) {
  if (thread.archived && thread.unarchivable) await thread.setArchived(false, 'Séparateur de semaine');
  if (!thread.joined && thread.joinable) await thread.join();
}

/**
 * Envoie le texte des séparateurs dans chaque salon de la liste (d'un seul serveur si `guildId` est donné).
 * Si le dernier message du salon est déjà le dernier séparateur envoyé par le bot, rien n'est reposté.
 * `test` (« Tester les séparateurs ») : toujours envoyé, gardé à part pour pouvoir le supprimer ensuite, sans
 * compter comme le séparateur de la semaine.
 * @returns {Promise<{ channelId: string, status: 'sent'|'already'|'no_text'|'missing'|'error', url?: string, error?: string }[]>}
 *   Rapport par salon : envoyé, déjà présent, pas de texte choisi, salon introuvable / inaccessible, erreur.
 */
async function sendSeparators(client, { guildId = null, test = false } = {}) {
  const entries = await SeparatorChannel.find(guildId ? { guildId } : {});
  const texts = new Map();
  const report = [];
  for (const entry of entries) {
    if (!texts.has(entry.guildId)) texts.set(entry.guildId, (await SeparatorText.findOne({ guildId: entry.guildId }))?.text ?? '');
    const text = texts.get(entry.guildId);
    if (!text) {
      logAction('Séparateurs', `Aucun texte choisi pour le serveur ${entry.guildId} : rien n'est envoyé dans ${entry.channelId}`);
      report.push({ channelId: entry.channelId, status: 'no_text' });
      continue;
    }
    try {
      const channel = await client.channels.fetch(entry.channelId).catch(() => null);
      if (!channel?.isTextBased?.() || !channel.isSendable?.()) {
        console.warn(`[Séparateurs] Salon ${entry.channelId} introuvable ou inaccessible au bot.`);
        report.push({ channelId: entry.channelId, status: 'missing' });
        continue;
      }
      const [last] = [...(await channel.messages.fetch({ limit: 1 })).values()];
      if (!test && last && entry.lastMessageId && last.id === entry.lastMessageId) {
        logAction('Séparateurs', `#${channel.name} : le dernier message est déjà le séparateur, rien n'est reposté`);
        report.push({ channelId: entry.channelId, status: 'already', url: messageUrl(entry.guildId, entry.channelId, last.id) });
        continue;
      }
      if (channel.isThread?.()) await prepareThread(channel);
      // Texte seul (contenu du message, sans composant) ; les mentions éventuelles ne notifient personne.
      const message = await channel.send({ content: text, allowedMentions: { parse: [] } });
      const update = test ? { $push: { testMessageIds: message.id } } : { $set: { lastMessageId: message.id, lastSentAt: new Date() } };
      await SeparatorChannel.updateOne({ _id: entry._id }, update);
      logAction('Séparateurs', `Séparateur${test ? ' de test' : ''} envoyé dans #${channel.name} : ${message.url}`);
      report.push({ channelId: entry.channelId, status: 'sent', url: message.url });
    } catch (error) {
      console.error(`[Séparateurs] Envoi impossible dans ${entry.channelId} :`, error);
      report.push({ channelId: entry.channelId, status: 'error', error: error.message });
    }
  }
  return report;
}

/**
 * Supprime les séparateurs envoyés par « Tester les séparateurs » dans les salons de la liste du serveur.
 * Message déjà supprimé ou salon disparu : retiré de la liste sans erreur.
 * @returns {Promise<{ deleted: number, failed: number }>} Supprimés, et ceux qui n'ont pas pu l'être (gardés).
 */
async function deleteTestSeparators(client, guildId) {
  let deleted = 0;
  let failed = 0;
  for (const entry of await SeparatorChannel.find({ guildId })) {
    if (!entry.testMessageIds?.length) continue;
    const channel = await client.channels.fetch(entry.channelId).catch(() => null);
    if (channel?.isThread?.()) await prepareThread(channel).catch(() => null);
    const kept = [];
    for (const messageId of channel ? entry.testMessageIds : []) {
      try {
        await channel.messages.delete(messageId);
        deleted += 1;
      } catch (error) {
        if (error.code === 10008) continue; // déjà supprimé
        console.error(`[Séparateurs] Suppression du séparateur de test ${messageId} impossible :`, error);
        kept.push(messageId);
        failed += 1;
      }
    }
    await SeparatorChannel.updateOne({ _id: entry._id }, { $set: { testMessageIds: kept } });
  }
  return { deleted, failed };
}

/** Programme l'envoi des séparateurs tous les dimanches à 23:59:59. */
function scheduleSeparators(client, from = Date.now()) {
  const next = getNextSendTime(from);
  const when = `${formatDateTime(next, config.timezone)}:${SEND_SECONDS}`;
  if (isStartupDone()) logAction('Séparateurs', `Prochain envoi le ${when}`);
  else setStartupFact('separatorsNext', when);
  setTimeout(async () => {
    try {
      // File des actions : poster les séparateurs (priorité 2).
      if (isDatabaseConnected()) await enqueue(PRIORITY.POST, 'Poster les séparateurs', () => sendSeparators(client));
      else console.warn('[Séparateurs] Base de données injoignable : envoi de cette semaine annulé.');
    } catch (error) {
      console.error('[Séparateurs] Erreur :', error);
    }
    // À partir de l'heure prévue (et non de l'heure actuelle) : jamais deux envois la même semaine.
    scheduleSeparators(client, next.getTime() + 1000);
  }, Math.max(0, next.getTime() - Date.now()));
}

module.exports = { deleteTestSeparators, getNextSendTime, messageUrl, scheduleSeparators, sendSeparators };
