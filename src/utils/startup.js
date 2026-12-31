const { logAction } = require('./logger');

/**
 * Démarrage du bot : les informations sont rassemblées puis affichées d'un coup dans le tableau de démarrage.
 * Une fois le tableau affiché, tout repasse dans le journal habituel.
 */
const state = { done: false, notes: [], facts: {} };

/** Remarque du démarrage (valeur par défaut utilisée, collection renommée…) ; ensuite, ligne du journal. */
function startupNote(scope, message) {
  if (state.done) logAction(scope, message);
  else state.notes.push(message);
}

/** Information du tableau de démarrage. */
const setStartupFact = (key, value) => {
  state.facts[key] = value;
};

const isStartupDone = () => state.done;

/** Tableau affiché : les remarques suivantes vont dans le journal. */
function finishStartup() {
  state.done = true;
  return state;
}

module.exports = { finishStartup, isStartupDone, setStartupFact, startupNote, startupState: state };
