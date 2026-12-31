const { isValidObjectId } = require('mongoose');
const Patrol = require('../models/Patrol');
const PatrolDone = require('../models/PatrolDone');
const { logAction } = require('../utils/logger');

/** Patrouille en cours (Patrouille-EnCours), ou à défaut terminée (Patrouille-Terminee). */
async function findPatrol(id) {
  if (!isValidObjectId(id)) return null;
  return (await Patrol.findById(id)) ?? (await PatrolDone.findById(id));
}

/** Patrouille dont c'est le message, en cours ou terminée. */
async function findPatrolByMessage(messageId) {
  return (await Patrol.findOne({ messageId })) ?? (await PatrolDone.findOne({ messageId }));
}

/** Déplace une patrouille terminée de Patrouille-EnCours vers Patrouille-Terminee. */
async function archivePatrol(patrol) {
  try {
    await PatrolDone.create(patrol.toObject());
  } catch (error) {
    if (error.code !== 11000) throw error; // déjà dans Patrouille-Terminee
  }
  await Patrol.deleteOne({ _id: patrol._id });
  logAction('BDD', `Patrouille ${patrol.name} (${patrol._id}) déplacée de Patrouille-EnCours vers Patrouille-Terminee`);
}

/** Patrouille annulée : supprimée de la base. */
async function deletePatrol(patrol) {
  await Patrol.deleteOne({ _id: patrol._id });
  logAction('BDD', `Suppression dans Patrouille-EnCours : patrouille ${patrol.name} (${patrol._id}) annulée`);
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

/**
 * Patrouilles restées dans Patrouille-EnCours (ex : anciennes données) : terminées → Patrouille-Terminee,
 * annulées → supprimées.
 */
async function moveFinishedPatrols() {
  for (const patrol of await Patrol.find({ status: 'done' })) await archivePatrol(patrol);
  for (const patrol of await Patrol.find({ status: 'cancelled' })) await deletePatrol(patrol);
  const { deletedCount } = await PatrolDone.deleteMany({ status: 'cancelled' });
  if (deletedCount) logAction('BDD', `Suppression dans Patrouille-Terminee : ${deletedCount} patrouille(s) annulée(s)`);
}

module.exports = { archivePatrol, deletePatrol, findPatrol, findPatrolByMessage, moveFinishedPatrols, restorePatrol };
