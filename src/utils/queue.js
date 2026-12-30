const { logAction } = require('./logger');

/**
 * File des actions du bot : une action à la fois, la plus prioritaire d'abord (1 : la plus importante,
 * 5 : la moins importante) ; à priorité égale, la première arrivée est faite en premier.
 * Une action déjà commencée n'est pas interrompue : une action prioritaire qui arrive passe devant celles
 * qui attendent.
 */

/** Priorité de chaque action. */
const PRIORITY = {
  /** Poster une session ATM, une patrouille, une PDS, les séparateurs. */
  POST: 2,
  /** Renumérotation des PDS du jour après une suppression. */
  RENUMBER: 4,
  /** Fin de session ATM (✏️ des PDS désactivés), suppression des messages de rappel / dispatch. */
  CLEANUP: 5,
};

const waiting = [];
let sequence = 0;
let running = false;

async function work() {
  if (running) return;
  running = true;
  while (waiting.length) {
    // La plus prioritaire, puis la plus ancienne.
    waiting.sort((a, b) => a.priority - b.priority || a.sequence - b.sequence);
    const action = waiting.shift();
    try {
      action.resolve(await action.task());
    } catch (error) {
      console.error(`[File] Erreur pendant « ${action.name} » :`, error);
      action.reject(error);
    }
  }
  running = false;
}

/**
 * Ajoute une action à la file.
 * @param {1|2|3|4|5} priority
 * @param {string} name Nom de l'action (journal).
 * @param {() => Promise<any>} task
 * @returns {Promise<any>} Le résultat de l'action, une fois faite.
 */
function enqueue(priority, name, task) {
  return new Promise((resolve, reject) => {
    waiting.push({ priority, sequence: (sequence += 1), name, task, resolve, reject });
    if (waiting.length > 1 || running) logAction('File', `« ${name} » (priorité ${priority}) ajoutée : ${waiting.length} action(s) en attente`);
    work();
  });
}

/** Ajoute une action sans attendre qu'elle soit faite (ses erreurs sont journalisées). */
function enqueueInBackground(priority, name, task) {
  enqueue(priority, name, task).catch(() => null);
}

module.exports = { PRIORITY, enqueue, enqueueInBackground };
