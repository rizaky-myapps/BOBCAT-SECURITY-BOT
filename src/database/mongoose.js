const mongoose = require('mongoose');
const { addFallbackDnsServers, resilientLookup } = require('./dns');
const { logAction } = require('../utils/logger');

mongoose.set('strictQuery', true);

/** Anciens noms des collections → nouveaux, dans l'ordre (un nom a pu changer plusieurs fois). */
const COLLECTION_RENAMES = [
  ['PDS-ATM', 'Session-ATM-PDS'],
  ['Sessions-ATM', 'Session-ATM'],
  ['Sessions-ATM-Draft', 'Session-ATM-Draft'],
  ['Lieu-Patrouille-List', 'Patrouille-Lieux'],
  ['Patrouille', 'Patrouille-EnCours'],
  ['Session-ATM', 'ATM-EnCours'],
  ['Session-ATM-Basket', 'ATM-Terminee'],
  ['Session-ATM-Draft', 'ATM-Brouillons'],
  ['Session-ATM-Experience', 'ATM-ExNewAgent'],
  ['Session-ATM-PDS', 'ATM-PDS'],
  ['Superviseur-List', 'ATM-Superviseur'],
  ['Separateur-List', 'Separateur-Salons'],
];

/** Délai entre deux tentatives de connexion au démarrage. */
const RETRY_DELAY = 10_000;

/** Erreur réseau (serveur injoignable, DNS…) : la connexion peut réussir plus tard. */
const isNetworkError = (error) =>
  /^Mongo(ose)?(ServerSelection|Network|NetworkTimeout)Error$/.test(error?.name ?? '') ||
  /buffering timed out/.test(error?.message ?? '') ||
  ['EAI_AGAIN', 'ENOTFOUND', 'ETIMEOUT', 'ECONNREFUSED', 'ECONNRESET'].includes(error?.code);

/** La base est-elle joignable en ce moment ? */
const isDatabaseConnected = () => mongoose.connection.readyState === mongoose.STATES.connected;

/**
 * Connexion à MongoDB. Au démarrage, une erreur réseau est réessayée toutes les 10 secondes jusqu'à la
 * connexion. Ensuite, le driver se reconnecte tout seul si la connexion est perdue.
 * @param {string} uri URI MongoDB (MONGODB_URI)
 * @param {string|null} dbName Nom de la base (MONGODB_FOLDER)
 */
async function connectDatabase(uri, dbName) {
  addFallbackDnsServers();
  const options = { lookup: resilientLookup, ...(dbName ? { dbName } : {}) };

  for (let attempt = 1; ; attempt++) {
    try {
      await mongoose.connect(uri, options);
      break;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      console.warn(`[MongoDB] Connexion impossible (tentative ${attempt}) : ${error.message}. Nouvel essai dans 10 secondes.`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY));
    }
  }
  logAction('MongoDB', `Connecté à la base « ${mongoose.connection.name} »`);
  // Mongoose crée les collections (vides) au démarrage : on attend la fin, puis on les remplace par les anciennes.
  await Promise.all(Object.values(mongoose.models).map((model) => model.init().catch(() => null)));
  for (const [from, to] of COLLECTION_RENAMES) await renameCollection(from, to);

  mongoose.connection.on('error', (error) => console.error('[MongoDB] Erreur :', error));
  mongoose.connection.on('disconnected', () => console.warn('[MongoDB] Connexion perdue : reconnexion automatique en cours…'));
  mongoose.connection.on('reconnected', () => logAction('MongoDB', 'Reconnecté à la base'));
}

/**
 * Renomme une collection existante, une seule fois : si l'ancienne existe et que la nouvelle n'existe pas ou est
 * vide (Mongoose a pu la créer vide au démarrage, avant le renommage).
 */
async function renameCollection(from, to) {
  const { db } = mongoose.connection;
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
  if (!names.includes(from)) return;
  if (names.includes(to) && (await db.collection(to).estimatedDocumentCount()) > 0) {
    console.warn(`[MongoDB] « ${from} » et « ${to} » contiennent toutes les deux des données : « ${from} » n'est pas renommée.`);
    return;
  }
  await db.renameCollection(from, to, { dropTarget: true });
  logAction('BDD', `Collection « ${from} » renommée en « ${to} »`);
}

async function disconnectDatabase() {
  await mongoose.disconnect();
}

module.exports = { connectDatabase, disconnectDatabase, isDatabaseConnected, isNetworkError };
