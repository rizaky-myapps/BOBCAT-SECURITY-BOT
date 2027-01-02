const fs = require('node:fs');
const { ensureLocalFile } = require('../utils/localFile');
const { startupNote } = require('../utils/startup');
const supprimerPds = require('./supprimerPds');
const patrouille = require('./patrouille');
const gestion = require('./gestion');
const atm = require('./atm');
const reouvrirPatrouille = require('./reouvrirPatrouille');
// Temporaire : /experience-atm
const experienceAtm = require('./experienceAtm');

/** Commandes du bot : commandes slash et commande du menu contextuel des messages. */
const ALL_COMMANDS = [atm, supprimerPds, patrouille, reouvrirPatrouille, gestion, experienceAtm];

/** Valeurs par défaut (config.json absent, ou commande absente de config.json) : toutes les commandes activées. */
const DEFAULT_COMMANDS = Object.fromEntries(ALL_COMMANDS.map((command) => [command.data.name, true]));

/** Contenu de config.json avec les valeurs par défaut. */
const defaultFile = () => `${JSON.stringify({ commands: DEFAULT_COMMANDS }, null, 2)}\n`;

/** Section « commands » d'un fichier de configuration JSON. */
function readCommands(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')).commands ?? {};
  } catch (error) {
    throw new Error(`Fichier de configuration illisible (${file}) : ${error.message}`);
  }
}

/**
 * Lit config.json (à la racine du projet, non suivi par git) : « commands » → nom de la commande : true / false.
 * Une commande absente prend la valeur par défaut (activée) ; une autre valeur que true / false empêche le bot
 * de démarrer.
 */
function loadCommandSettings() {
  const local = readCommands(ensureLocalFile('config.json', 'config.example.json', defaultFile));
  const names = ALL_COMMANDS.map((command) => command.data.name);

  const fromDefaults = names.filter((name) => !(name in local));
  const settings = Object.fromEntries(names.map((name) => [name, name in local ? local[name] : DEFAULT_COMMANDS[name]]));
  const invalid = names.filter((name) => typeof settings[name] !== 'boolean');
  if (invalid.length) {
    throw new Error(`config.json : indique true ou false dans « commands » pour : ${invalid.join(', ')}`);
  }
  if (fromDefaults.length) {
    startupNote('Config', `config.json : valeur par défaut (activée) utilisée pour ${fromDefaults.join(', ')}`);
  }
  return settings;
}

const settings = loadCommandSettings();

module.exports = {
  /** Commandes activées : enregistrées auprès de Discord et traitées par le bot. */
  commands: ALL_COMMANDS.filter((command) => settings[command.data.name]),
  /** Commandes désactivées : retirées de Discord au démarrage. */
  disabledCommands: ALL_COMMANDS.filter((command) => !settings[command.data.name]),
};
