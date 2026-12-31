const mongoose = require('mongoose');
const { version: discordVersion } = require('discord.js');
const pkg = require('../package.json');
const { config } = require('./config');
const { finishStartup, startupState } = require('./utils/startup');

/* ------------------------------------------------------------------ */
/* Mise en forme : largeur affichée, couleurs, retour à la ligne       */
/* ------------------------------------------------------------------ */

/** Largeur affichée dans la console (émojis et caractères asiatiques : 2, accents combinés : 0). */
function displayWidth(text) {
  let width = 0;
  for (const char of text) {
    if (/[\u200d\ufe0e\ufe0f\p{Mn}]/u.test(char)) continue;
    const code = char.codePointAt(0);
    const wide =
      /\p{Extended_Pictographic}/u.test(char) && code > 0x2bff
        ? true
        : (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) ||
          (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60) ||
          (code >= 0xffe0 && code <= 0xffe6) || code >= 0x1f000;
    width += wide ? 2 : 1;
  }
  return width;
}

const pad = (text, width) => text + ' '.repeat(Math.max(0, width - displayWidth(text)));

const colors = process.stdout.hasColors?.() ?? false;
const paint = (code) => (text) => (colors ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = paint('1');
const cyan = paint('1;36');
const yellow = paint('1;33');
const green = paint('32');
const red = paint('31');
const orange = paint('33');
const dim = paint('2');

/** Couleur des symboles d'état (✓ vert, ✗ rouge, ! orange). */
const colorize = (text) => text.replace(/✓/g, green('✓')).replace(/✗/g, red('✗')).replace(/(^|\s)!(\s)/g, (m, a, b) => `${a}${orange('!')}${b}`);

/** Découpe un texte en lignes de `width` colonnes au plus (mots coupés s'ils sont trop longs). */
function wrap(text, width) {
  const lines = [];
  for (const paragraph of String(text).split('\n')) {
    let line = '';
    for (let word of paragraph.split(' ')) {
      while (displayWidth(word) > width) {
        if (line) {
          lines.push(line);
          line = '';
        }
        let cut = '';
        for (const char of word) {
          if (displayWidth(cut + char) > width) break;
          cut += char;
        }
        lines.push(cut);
        word = word.slice(cut.length);
      }
      if (!line) line = word;
      else if (displayWidth(`${line} ${word}`) <= width) line += ` ${word}`;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

/**
 * Tableau encadré : `rows` = { section } (titre de partie) ou { key, value }.
 * @param {string} title
 * @param {({ section: string }|{ key: string, value: string })[]} rows
 */
function renderTable(title, rows) {
  const MAX_VALUE = 74;
  const keyWidth = Math.max(...rows.filter((r) => r.key).map((r) => displayWidth(r.key)));
  const valueWidth = Math.min(MAX_VALUE, Math.max(...rows.filter((r) => r.key).flatMap((r) => String(r.value).split('\n').map(displayWidth))));
  const inner = keyWidth + 3 + valueWidth;
  const line = (left, mid, right, split) =>
    dim(split ? `${left}${'─'.repeat(keyWidth + 2)}${mid}${'─'.repeat(valueWidth + 2)}${right}` : `${left}${'─'.repeat(inner + 2)}${right}`);
  const full = (text, color) => {
    const space = inner - displayWidth(text);
    const left = Math.floor(space / 2);
    return `${dim('│')} ${' '.repeat(left)}${color(text)}${' '.repeat(space - left)} ${dim('│')}`;
  };

  const out = [line('┌', '', '┐'), full(title, cyan)];
  let previous = 'title';
  for (const row of rows) {
    if (row.section) {
      out.push(previous === 'row' ? line('├', '┴', '┤', true) : line('├', '', '┤'));
      out.push(full(row.section, yellow));
      out.push(line('├', '┬', '┤', true));
      previous = 'section';
      continue;
    }
    wrap(row.value, valueWidth).forEach((text, i) => {
      const key = i === 0 ? bold(pad(row.key, keyWidth)) : ' '.repeat(keyWidth);
      out.push(`${dim('│')} ${key} ${dim('│')} ${colorize(pad(text, valueWidth))} ${dim('│')}`);
    });
    previous = 'row';
  }
  out.push(previous === 'row' ? line('└', '┴', '┘', true) : line('└', '', '┘'));
  return out.join('\n');
}

/* ------------------------------------------------------------------ */
/* Contenu                                                             */
/* ------------------------------------------------------------------ */

const CHANNELS = [
  ['sessionAtm', 'Sessions ATM', 'BOBCAT_SESSION_ATM_CHANNEL_ID'],
  ['coAtm', 'CO-ATM', 'BOBCAT_COATM_CHANNEL_ID'],
  ['rechercheAtm', 'Recherche ATM', 'BOBCAT_RECHERCHE_ATM_CHANNEL_ID'],
  ['pdsAtm', 'PDS ATM', 'BOBCAT_PDS_ATM_CHANNEL_ID'],
  ['pdsPatrouille', 'PDS patrouille', 'BOBCAT_PDS_PATROUILLE_CHANNEL_ID'],
  ['logs', 'Logs', 'BOBCAT_LOGS_CHANNEL_ID'],
];

const ROLES = [
  ['direction', 'Direction', 'BOBCAT_DIRECTION_ROLE_ID'],
  ['coAtm', 'CO ATM', 'BOBCAT_CO_ATM_ROLE_ID'],
  ['employees', 'Employés', 'BOBCAT_EMPLOYEES_ROLE_ID'],
  ['unite2Roues', 'Unité 2 roues', 'BOBCAT_UNITE_2_ROUES_ROLE_ID'],
  ['uniteK9', 'Unité K9', 'BOBCAT_UNITE_K9_ROLE_ID'],
  ['recruteur', 'Recruteur', 'BOBCAT_RECRUTEUR_ROLE_ID'],
  ['formateur', 'Formateur', 'BOBCAT_FORMATEUR_ROLE_ID'],
  ['fusilAPompe', 'Fusil à pompe', 'BOBCAT_FUSIL_A_POMPE_ROLE_ID'],
  ['fusilAntiEmeute', 'Fusil anti-émeute', 'BOBCAT_FUSIL_ANTI_EMEUTE_ROLE_ID'],
];

const STATUS_LABELS = { online: 'en ligne', idle: 'inactif', dnd: 'ne pas déranger', invisible: 'invisible' };

/** Ligne d'un salon : « ✓ #nom », sinon pourquoi il manque. */
async function channelValue(client, id, envName) {
  if (!id) return `✗ non configuré (${envName})`;
  const channel = await client.channels.fetch(id).catch(() => null);
  return channel ? `✓ #${channel.name}` : `✗ introuvable ou inaccessible (${id})`;
}

/** Ligne d'un rôle : « ✓ @nom », sinon pourquoi il manque. */
function roleValue(guild, id, envName) {
  if (!id) return `✗ non configuré (${envName})`;
  const role = guild?.roles.cache.get(id);
  return role ? `✓ @${role.name}` : `✗ introuvable sur le serveur (${id})`;
}

/** Nombre de documents (« ? » si la base ne répond pas). */
const count = (model, filter = {}) =>
  require(`./models/${model}`)
    .countDocuments(filter)
    .catch(() => '?');

/** Lignes du tableau de démarrage. */
async function buildRows(client) {
  const { facts, notes } = startupState;
  const guild = config.discord.guildId ? client.guilds.cache.get(config.discord.guildId) : client.guilds.cache.first();
  const commands = facts.commands;
  const { getPresenceSettings, activityLabel } = require('./gestion/botPresence');
  const presence = await getPresenceSettings().catch(() => null);
  const [sessions, patrols, places, vehicles, supervisors, separators] = await Promise.all([
    count('AtmSession'),
    count('Patrol', { status: 'in_progress' }),
    count('PatrolPlace'),
    count('Vehicle'),
    count('Supervisor'),
    count('SeparatorChannel'),
  ]);

  const rows = [
    { section: 'DISCORD' },
    { key: 'Bot', value: `✓ ${client.user.tag} (${client.user.id})` },
    { key: 'Serveur', value: guild ? `✓ ${guild.name} (${guild.id}) • ${guild.memberCount} membres` : `✗ introuvable (${config.discord.guildId ?? 'BOBCAT_GUILD_ID'})` },
    {
      key: 'Commandes',
      value: commands ? `✓ ${commands.registered.length} (${commands.scope}) : ${commands.registered.join(', ')}` : '✗ non enregistrées (voir l\'erreur plus haut)',
    },
    ...(commands?.disabled.length ? [{ key: 'Désactivées', value: `! ${commands.disabled.join(', ')} (config.json)` }] : []),
    {
      key: 'Statut du bot',
      value: presence
        ? [STATUS_LABELS[presence.status], presence.customStatus && `« ${presence.customStatus} »`, activityLabel(presence)?.replace(/\*\*/g, '')]
            .filter(Boolean)
            .join(' • ')
        : '? base injoignable',
    },
    { section: 'SALONS' },
    ...(await Promise.all(CHANNELS.map(async ([key, label, env]) => ({ key: label, value: await channelValue(client, config.channels[key], env) })))),
    { section: 'RÔLES' },
    ...ROLES.map(([key, label, env]) => ({ key: label, value: roleValue(guild, config.roles[key], env) })),
    { section: 'BASE DE DONNÉES' },
    { key: 'MongoDB', value: `✓ ${mongoose.connection.name} sur ${mongoose.connection.host}` },
    { key: 'Contenu', value: `${sessions} session(s) ATM ouverte(s) • ${patrols} patrouille(s) en cours` },
    { key: 'Gestion', value: `${places} lieu(x) • ${vehicles} véhicule(s) • ${supervisors} superviseur(s) • ${separators} salon(s) de séparateur` },
    {
      key: 'Cloudinary',
      value: require('./services/cloudinary').isCloudinaryEnabled()
        ? `✓ dossier ${config.cloudinary.folder}`
        : '✗ identifiants absents : ajout de photos aux sessions désactivé',
    },
    { section: 'RÉGLAGES' },
    { key: 'Fuseau horaire', value: config.timezone },
    { key: 'Minimum ATM', value: `${config.atmMinAgents} personne(s) sur le dispatch (ATM_MIN_AGENTS)` },
    { key: 'Patrouille', value: `« toujours en cours ? » après ${config.patrolInactivityMinutes} min sans action (PATROL_INACTIVITY_MINUTES)` },
    { key: 'Séparateurs', value: facts.separatorsNext ? `prochain envoi le ${facts.separatorsNext}` : '?' },
  ];
  if (notes.length) rows.push({ section: 'REMARQUES' }, ...notes.map((note, i) => ({ key: `Remarque ${i + 1}`, value: `! ${note}` })));
  return rows;
}

/** Tableau affiché une fois le bot prêt : toutes les informations du démarrage. */
async function printStartupReport(client) {
  const title = `${client.user.username.toUpperCase()} v${pkg.version} • prêt en ${process.uptime().toFixed(1).replace('.', ',')} s • Node ${process.version} • discord.js ${discordVersion}`;
  const rows = await buildRows(client);
  finishStartup();
  console.log(`\n${renderTable(title, rows)}\n`);
}

module.exports = { displayWidth, printStartupReport, renderTable };
