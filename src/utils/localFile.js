const fs = require('node:fs');
const path = require('node:path');
const { startupNote } = require('./startup');

/** Racine du projet (fichiers de configuration modifiables : config.json, emoji.txt). */
const ROOT = path.join(__dirname, '..', '..');

/**
 * Chemin d'un fichier de configuration local, non suivi par git (il n'est donc jamais écrasé par un
 * déploiement). Au premier démarrage, il est créé à partir de son modèle (ex : emoji.example.txt), ou, si le
 * modèle n'est pas là non plus, avec les valeurs par défaut du bot.
 * @param {string} name
 * @param {string} exampleName
 * @param {() => string} defaultContent Contenu du fichier avec les valeurs par défaut.
 * @returns {string} Chemin du fichier local.
 */
function ensureLocalFile(name, exampleName, defaultContent) {
  const file = path.join(ROOT, name);
  if (fs.existsSync(file)) return file;
  const example = path.join(ROOT, exampleName);
  if (fs.existsSync(example)) {
    fs.copyFileSync(example, file);
    startupNote('Config', `${name} absent : créé à partir de ${exampleName}`);
  } else {
    fs.writeFileSync(file, defaultContent());
    startupNote('Config', `${name} absent (et ${exampleName} aussi) : créé avec les valeurs par défaut`);
  }
  return file;
}

module.exports = { ensureLocalFile };
