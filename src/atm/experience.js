const AtmExperience = require('../models/AtmExperience');
const { logAction } = require('../utils/logger');

/*
 * Logo 🆕 : membres qui n'ont encore jamais fait de session ATM. La liste de ceux qui en ont déjà fait est
 * gardée en mémoire (chargée au démarrage, mise à jour à chaque changement) pour l'affichage des messages.
 */

/** guildId → identifiants des membres ayant déjà fait une session ATM. */
const experienced = new Map();
let loaded = false;

const setOf = (guildId) => {
  if (!experienced.has(guildId)) experienced.set(guildId, new Set());
  return experienced.get(guildId);
};

/** Charge la liste depuis la base (au démarrage). */
async function loadExperience() {
  const entries = await AtmExperience.find({});
  experienced.clear();
  for (const entry of entries) setOf(entry.guildId).add(entry.userId);
  loaded = true;
  logAction('Expérience ATM', `${entries.length} membre(s) ayant déjà fait une session ATM`);
}

const isExperienceLoaded = () => loaded;

/** Le membre n'a encore jamais fait de session ATM (logo 🆕) ? Liste pas encore chargée : non. */
const isNewcomer = (guildId, userId) => loaded && Boolean(userId) && !setOf(guildId).has(userId);

/** Membres ayant déjà fait une session ATM. */
const getExperiencedIds = (guildId) => [...setOf(guildId)];

/**
 * Référence des membres comme ayant déjà fait une session ATM.
 * @param {'session'|'manuel'} source
 */
async function markExperienced(guildId, userIds, source, sessionId = null) {
  const added = userIds.filter((userId) => userId && !setOf(guildId).has(userId));
  if (!added.length) return [];
  await AtmExperience.bulkWrite(
    added.map((userId) => ({
      updateOne: {
        filter: { guildId, userId },
        update: { $setOnInsert: { guildId, userId, source, sessionId } },
        upsert: true,
      },
    })),
  );
  for (const userId of added) setOf(guildId).add(userId);
  logAction('Expérience ATM', `Référencé(s) (${source}) : ${added.join(', ')}`);
  return added;
}

/** Retire des membres de la liste (ils retrouvent le logo 🆕 sur les prochaines sessions). */
async function unmarkExperienced(guildId, userIds) {
  const removed = userIds.filter((userId) => setOf(guildId).has(userId));
  if (!removed.length) return [];
  await AtmExperience.deleteMany({ guildId, userId: { $in: removed } });
  for (const userId of removed) setOf(guildId).delete(userId);
  logAction('Expérience ATM', `Retiré(s) de la liste : ${removed.join(', ')}`);
  return removed;
}

module.exports = { getExperiencedIds, isExperienceLoaded, isNewcomer, loadExperience, markExperienced, unmarkExperienced };
