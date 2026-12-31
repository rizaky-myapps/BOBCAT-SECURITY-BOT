const { isValidObjectId } = require('mongoose');
const Patrol = require('../models/Patrol');
const PatrolDone = require('../models/PatrolDone');
const { logAction } = require('../utils/logger');

/** Patrouille en cours (Patrouille-EnCours), ou à défaut terminée / annulée (Patrouille-Terminee). */
async function findPatrol(id) {
  if (!isValidObjectId(id)) return null;
  return (await Patrol.findById(id)) ?? (await PatrolDone.findById(id));
}

/** Patrouille dont c'est le message, en cours ou terminée. */
async function findPatrolByMessage(messageId) {
  return (await Patrol.findOne({ messageId })) ?? (await PatrolDone.findOne({ messageId }));
}

/** Déplace une patrouille terminée ou annulée de Patrouille-EnCours vers Patrouille-Terminee. */
async function archivePatrol(patrol) {
  try {
    await PatrolDone.create(patrol.toObject());
  } catch (error) {
    if (error.code !== 11000) throw error; // déjà dans Patrouille-Terminee
  }
  await Patrol.deleteOne({ _id: patrol._id });
  logAction('BDD', `Patrouille ${patrol.name} (${patrol._id}, ${patrol.status}) déplacée de Patrouille-EnCours vers Patrouille-Terminee`);
}

/**
 * Patrouille réouverte : remise dans Patrouille-EnCours (et retirée de Patrouille-Terminee).
 * Deux réouvertures en même temps : la seconde échoue (clé déjà présente, code 11000).
 * @returns {Promise<object>} La patrouille, désormais dans Patrouille-EnCours.
 */
async function restorePatrol(patrol) {
  if (patrol instanceof Patrol) return patrol.save(); // pas encore déplacée
  const restored = await Patrol.create(patrol.toObject());
  await PatrolDone.deleteOne({ _id: patrol._id });
  logAction('BDD', `Patrouille ${patrol.name} (${patrol._id}) déplacée de Patrouille-Terminee vers Patrouille-EnCours (réouverte)`);
  return restored;
}

/** Déplace vers Patrouille-Terminee les patrouilles terminées ou annulées restées dans Patrouille-EnCours. */
async function moveFinishedPatrols() {
  for (const patrol of await Patrol.find({ status: { $in: ['done', 'cancelled'] } })) {
    await archivePatrol(patrol);
  }
}

module.exports = { archivePatrol, findPatrol, findPatrolByMessage, moveFinishedPatrols, restorePatrol };
