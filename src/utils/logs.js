const { config } = require('../config');
const { textMessage } = require('./v2');

/**
 * Envoie un message de log (Components V2) dans le salon BOBCAT_LOGS_CHANNEL_ID.
 * @param {import('discord.js').Client} client
 * @param {string} content
 */
async function sendLog(client, content) {
  const channelId = config.channels.logs;
  if (!channelId) {
    console.warn(`[Logs] BOBCAT_LOGS_CHANNEL_ID non configuré : ${content}`);
    return;
  }
  try {
    const channel = await client.channels.fetch(channelId);
    await channel.send(textMessage(content));
  } catch (error) {
    console.error('[Logs] Envoi impossible :', error);
  }
}

/** Longueur maximale d'un log (un message Discord est limité à 4000 caractères de texte). */
const MAX_LOG_LENGTH = 3900;

/** Texte sur une ligne, sans accent grave (affiché entre accents graves). */
const inline = (value, max = 200) => {
  const text = String(value ?? '').replace(/`/g, "'").replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/**
 * Log d'une action d'un membre dans le salon des logs (même forme que « … ne fait plus partie de la liste des
 * superviseurs ») : « **[22] • Yvick Waler** a ajouté un superviseur. (<@id>) », puis les détails en citation.
 * N'attend pas l'envoi : le log ne retarde pas la réponse.
 * @param {import('discord.js').BaseInteraction} interaction
 * @param {string} action Ex. : « a ajouté un superviseur ».
 * @param {string[]} [details] Lignes « > **Champ :** `valeur` ».
 */
function logChange(interaction, action, details = []) {
  const { formatAgentName } = require('../atm/pds');
  const name = formatAgentName(interaction.member?.displayName ?? interaction.user.username) || interaction.user.username;
  let content = [`**${name}** ${action}. (<@${interaction.user.id}>)`, ...details].join('\n');
  if (content.length > MAX_LOG_LENGTH) content = `${content.slice(0, MAX_LOG_LENGTH - 1)}…`;
  void sendLog(interaction.client, content);
}

/** Ligne de détail d'un log : « > **Champ :** `valeur` ». */
const detail = (label, value) => `> **${label} :** \`${inline(value)}\``;

/** Ligne de détail avant → après : « > **Champ :** `avant` → `après` ». */
const change = (label, before, after) => `> **${label} :** \`${inline(before)}\` → \`${inline(after)}\``;

module.exports = { change, detail, inline, logChange, sendLog };
