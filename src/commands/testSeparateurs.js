const { InteractionContextType, MessageFlags, SlashCommandBuilder } = require('discord.js');
const { sendSeparators } = require('../gestion/separatorJob');
const { textMessage } = require('../utils/v2');
const { logAction, who } = require('../utils/logger');
const { PRIORITY, enqueue } = require('../utils/queue');
const EMOJI = require('../emoji');

/** Ligne du rapport pour un salon. */
function reportLine({ channelId, status, url, error }) {
  switch (status) {
    case 'sent':
      return `> ${EMOJI.SUCCES} <#${channelId}> : reçu — ${url}`;
    case 'already':
      return `> ${EMOJI.SUCCES} <#${channelId}> : déjà présent (dernier message du salon), pas renvoyé — ${url}`;
    case 'missing':
      return `> ${EMOJI.ERREUR} <#${channelId}> : non reçu — salon introuvable ou inaccessible au bot`;
    default:
      return `> ${EMOJI.ERREUR} <#${channelId}> : non reçu — ${error ?? 'erreur inconnue'}`;
  }
}

/** Rapport du test : salons ayant reçu le séparateur ou non. */
function renderReport(report) {
  if (!report.length) return `${EMOJI.INFO} Aucun salon dans la liste des séparateurs (/gestion → Séparateur de semaine).`;
  if (report.every((entry) => entry.status === 'no_text')) {
    return `${EMOJI.ERREUR} Aucun texte choisi (/gestion → Séparateur de semaine → « Choisir le texte ») : rien n'a été envoyé.`;
  }
  const received = report.filter((entry) => entry.status === 'sent' || entry.status === 'already').length;
  return [
    '## Test des séparateurs',
    ...report.map(reportLine),
    `-# ${report.length} salon(s) : ${received} reçu(s), ${report.length - received} non reçu(s).`,
  ].join('\n');
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('test-separateurs')
    .setDescription('Envoyer les séparateurs maintenant, avec le rapport des salons qui les ont reçus')
    .setContexts(InteractionContextType.Guild),

  /** Envoie les séparateurs du serveur maintenant (file des actions, priorité 2) puis affiche le rapport. */
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const report = await enqueue(PRIORITY.POST, `Tester les séparateurs (${who(interaction)})`, () =>
        sendSeparators(interaction.client, { guildId: interaction.guildId }),
      );
      logAction('Séparateurs', `Test lancé par ${who(interaction)} : ${report.filter((e) => ['sent', 'already'].includes(e.status)).length}/${report.length} salon(s) OK`);
      return interaction.editReply(textMessage(renderReport(report)));
    } catch (error) {
      console.error('[Séparateurs] Test impossible :', error);
      return interaction.editReply(textMessage(`${EMOJI.ERREUR} Test impossible : ${error.message}`));
    }
  },
};
