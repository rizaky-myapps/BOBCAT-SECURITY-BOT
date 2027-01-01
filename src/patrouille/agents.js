const { config } = require('../config');

/** Matricule du pseudo de serveur des employés, ex : « [22] • Yvick Waler » → 22 (null si absent). */
function getMatricule(member) {
  const match = /^\s*\[(\d{1,2})\]/.exec(member.displayName ?? '');
  return match ? Number(match[1]) : null;
}

/** Matricule sur deux chiffres : 7 → « 07 ». */
const formatMatricule = (matricule) => String(matricule).padStart(2, '0');

/** Matricules écrits dans le champ du modal (séparés par des espaces, virgules…), sans doublon : « 22, 07 » → [22, 7]. */
const parseMatricules = (text) => [...new Set((String(text ?? '').match(/\d+/g) ?? []).map(Number))];

/**
 * Employés (rôle employés) correspondant aux matricules écrits, d'après leur pseudo de serveur (« [22] • Yvick Waler »).
 * @param {import('discord.js').Guild} guild
 * @param {number[]} matricules
 * @returns {{ found: Map<number, import('discord.js').GuildMember>, missing: number[], duplicates: Map<number, import('discord.js').GuildMember[]> }}
 *   Trouvés, introuvables, et matricules portés par plusieurs employés.
 */
function findAgentsByMatricule(guild, matricules) {
  const employees = guild.members.cache.filter((member) => member.roles.cache.has(config.roles.employees) && !member.user?.bot);
  const found = new Map();
  const missing = [];
  const duplicates = new Map();
  for (const matricule of matricules) {
    const matches = [...employees.filter((member) => getMatricule(member) === matricule).values()];
    if (!matches.length) missing.push(matricule);
    else if (matches.length > 1) duplicates.set(matricule, matches);
    else found.set(matricule, matches[0]);
  }
  return { found, missing, duplicates };
}

const collator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });

/** Ordre des employés : le 69 en premier, puis par matricule ; ceux sans matricule à la fin. */
const rank = (member) => {
  const matricule = getMatricule(member);
  if (matricule === null) return Infinity;
  return matricule === 69 ? 1 : matricule;
};

/**
 * Tous les employés (rôle employés, sans les bots), triés par matricule puis par pseudo de serveur.
 * @param {import('discord.js').Guild} guild
 * @returns {import('discord.js').GuildMember[]}
 */
function listEmployees(guild) {
  return [...guild.members.cache.filter((member) => member.roles.cache.has(config.roles.employees) && !member.user?.bot).values()].sort(
    (a, b) => rank(a) - rank(b) || collator.compare(a.displayName, b.displayName),
  );
}

module.exports = { findAgentsByMatricule, formatMatricule, getMatricule, listEmployees, parseMatricules };
