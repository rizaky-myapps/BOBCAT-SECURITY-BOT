const { isValidObjectId } = require('mongoose');
const AtmSession = require('../models/AtmSession');
const PdsAtm = require('../models/PdsAtm');
const { MAX_MALLETTES } = require('../atm/constants');
const { FIELDS, getUploadedFiles } = require('../atm/modals');
const {
  canManagePds,
  createPds,
  deletePdsContent,
  isStandaloneEditable,
  renderPdsMessage,
  replacePdsImage,
  scheduleRenumber,
} = require('../atm/pds');
const { findSession, getEmployeeIds, sessionUrl } = require('../atm/service');
const { STANDALONE_MAX_AGENTS, buildPdsEditModal, getStandaloneAgents } = require('../atm/sessionModals');
const { PRIORITY, enqueue } = require('../utils/queue');
const { ephemeralText, textMessage } = require('../utils/v2');
const { logAction, who } = require('../utils/logger');
const { logChange } = require('../utils/logs');
const { toUnix } = require('../utils/date');
const EMOJI = require('../emoji');

/** Message de refus : qui peut gérer cette PDS. */
const forbiddenMessage = (pds, action) =>
  pds.sessionId
    ? `${EMOJI.INTERDIT} Seuls le CO-ATM de la session, son superviseur et la direction peuvent ${action} cette PDS.`
    : `${EMOJI.INTERDIT} Seuls l'auteur de cette PDS et la direction peuvent ${action} cette PDS.`;

/**
 * Charge la PDS et sa session. PDS d'une session : CO-ATM de la session, son superviseur et direction, tant que la session est
 * en cours. PDS sans session (« Remplissage unique sans session » de /atms) : son auteur et la direction, pendant 15 min
 * après sa création.
 */
async function loadEditablePds(interaction, id) {
  const pds = isValidObjectId(id) ? await PdsAtm.findById(id) : null;
  const session = pds?.sessionId ? await findSession(String(pds.sessionId)) : null;

  let error = null;
  if (!pds || (pds.sessionId && !session)) error = `${EMOJI.ERREUR} Cette PDS est introuvable.`;
  else if (!canManagePds(interaction, pds, session)) error = forbiddenMessage(pds, 'modifier');
  else if (session && session.status !== 'in_progress') error = `${EMOJI.ERREUR} La session n'est plus active : la modification n'est pas possible.`;
  else if (!session && !isStandaloneEditable(pds)) error = `${EMOJI.ERREUR} Un remplissage unique sans session n'est modifiable que pendant les 15 minutes qui suivent son envoi.`;

  if (error) {
    await interaction.reply(ephemeralText(error));
    return null;
  }
  return { pds, session };
}

/** Bouton ✏️ : modifier la photo et le nombre de mallettes. */
async function handlePdsEditButton(interaction, [id]) {
  const loaded = await loadEditablePds(interaction, id);
  if (!loaded) return;
  return interaction.showModal(buildPdsEditModal(loaded.pds));
}

async function handlePdsEditModal(interaction, [id]) {
  const loaded = await loadEditablePds(interaction, id);
  if (!loaded) return;
  const { pds, session } = loaded;

  const mallettes = Number(interaction.fields.getStringSelectValues(FIELDS.mallettes)[0]);
  const [attachment] = getUploadedFiles(interaction, FIELDS.photo);
  if (!Number.isInteger(mallettes) || mallettes < 1 || mallettes > MAX_MALLETTES) {
    return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Nombre de mallettes invalide.`));
  }
  if (attachment && !attachment.contentType?.startsWith('image/')) {
    return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Le fichier envoyé doit être une image.`));
  }

  // L'envoi de la photo sur Cloudinary peut dépasser les 3 secondes accordées par Discord.
  await interaction.deferUpdate();
  try {
    if (attachment) await replacePdsImage(pds, attachment);
    pds.mallettes = mallettes;
    await pds.save();
    logAction('PDS', `PDS n°${pds.number} modifiée par ${who(interaction)} (${mallettes} mallette(s)${attachment ? ', nouvelle photo' : ''})`);
  } catch (error) {
    console.error('[PDS] Modification impossible :', error);
    return interaction.followUp(ephemeralText(`${EMOJI.ERREUR} Impossible de modifier la PDS : ${error.message}`));
  }

  // Relue en base : son numéro a pu changer entre-temps (renumérotation après une suppression).
  await interaction.editReply(renderPdsMessage((await PdsAtm.findById(pds._id)) ?? pds, session));
  return interaction.followUp(ephemeralText(`${EMOJI.SUCCES} PDS modifiée.`));
}

/** « Oui, supprimer la PDS » (menu contextuel « Supprimer la PDS ») : base de données, photo et message. */
async function handlePdsDeleteButton(interaction, [id]) {
  const pds = isValidObjectId(id) ? await PdsAtm.findById(id) : null;
  if (!pds) return interaction.update(textMessage(`${EMOJI.INFO} Cette PDS a déjà été supprimée.`));
  const session = pds.sessionId ? await findSession(String(pds.sessionId)) : null;
  if ((session || !pds.sessionId) && !canManagePds(interaction, pds, session)) {
    return interaction.reply(ephemeralText(forbiddenMessage(pds, 'supprimer')));
  }

  // Suppression atomique en base (évite une double suppression), puis photo et message.
  const deleted = await PdsAtm.findOneAndDelete({ _id: pds._id });
  if (!deleted) return interaction.update(textMessage(`${EMOJI.INFO} Cette PDS a déjà été supprimée.`));
  await interaction.deferUpdate();
  logAction('BDD', `Suppression dans Session-ATM-PDS : PDS ${deleted._id} (n°${deleted.number}) par ${who(interaction)}`);
  logChange(interaction, `a supprimé la PDS n°${String(deleted.number).padStart(2, '0')}`, [
    session ? `> **Session :** ${sessionUrl(session)}` : '> **Remplissage unique sans session**',
    ...(deleted.createdAt ? [`> **Postée le :** <t:${toUnix(deleted.createdAt)}:f> par <@${deleted.createdBy}>`] : []),
  ]);
  await deletePdsContent(interaction.client, deleted);
  // Les PDS suivantes du même jour prennent le numéro libéré (priorité 4).
  scheduleRenumber(interaction.client, deleted);
  return interaction.editReply(textMessage(`${EMOJI.SUPPRESSION} PDS n°${String(deleted.number).padStart(2, '0')} supprimée.`));
}

/** « Annuler » : la PDS n'est pas supprimée. */
async function handlePdsDeleteCancel(interaction) {
  return interaction.update(textMessage(`${EMOJI.RETOUR} Suppression annulée.`));
}

/**
 * Validation du modal « Remplissage unique sans session » de /atms (PDS sans session) : agents (jusqu'à 3 employés, en plus de celui
 * qui poste, CO-ATM), mallettes, photo.
 * Chargement affiché le temps que la PDS se poste (file des actions, priorité 2).
 */
async function handleStandalonePdsModal(interaction) {
  const agents = getStandaloneAgents(interaction);
  const mallettes = Number(interaction.fields.getStringSelectValues(FIELDS.mallettes)[0]);
  const [attachment] = getUploadedFiles(interaction, FIELDS.photo);
  const employees = getEmployeeIds(interaction.guild, [interaction.user.id]);

  let error = null;
  if (agents.length > STANDALONE_MAX_AGENTS) {
    error = `${EMOJI.ERREUR} Sélectionne au maximum ${STANDALONE_MAX_AGENTS} agents (tu es ajouté automatiquement comme CO-ATM).`;
  }
  else if (agents.some((userId) => !employees.includes(userId))) error = `${EMOJI.ERREUR} Les agents doivent avoir le rôle employés.`;
  else if (!Number.isInteger(mallettes) || mallettes < 1 || mallettes > MAX_MALLETTES) error = `${EMOJI.ERREUR} Nombre de mallettes invalide.`;
  else if (!attachment?.contentType?.startsWith('image/')) error = `${EMOJI.ERREUR} Ajoute une photo (image) de l'emplacement de l'ATM.`;
  if (error) return interaction.reply(ephemeralText(`${error}\nLa PDS n'a pas été envoyée.`));

  await interaction.reply(ephemeralText(`${EMOJI.ATTENTE} Envoi de la PDS en cours…`));
  try {
    const { pds, message } = await enqueue(PRIORITY.POST, `Poster une PDS sans session (${who(interaction)})`, () =>
      createPds(interaction, { agentIds: agents, mallettes, attachment }),
    );
    return interaction.editReply(textMessage(`${EMOJI.SUCCES} PDS n°${String(pds.number).padStart(2, '0')} postée : ${message.url}`));
  } catch (createError) {
    console.error('[PDS] Création impossible :', createError);
    return interaction.editReply(textMessage(`${EMOJI.ERREUR} Impossible d'envoyer la PDS : ${createError.message}`));
  }
}

module.exports = { handlePdsEditButton, handlePdsEditModal, handlePdsDeleteButton, handlePdsDeleteCancel, handleStandalonePdsModal };
