const { isValidObjectId } = require('mongoose');
const AtmDraft = require('../models/AtmDraft');
const { findConflictingSessions, sessionUrl } = require('../atm/service');
const { notifyResolution, renderSupervisionRequest, resolveRequest } = require('../atm/supervision');
const { ephemeralText } = require('../utils/v2');
const EMOJI = require('../emoji');

/**
 * Boutons « Je suis disponible » / « Pas disponible » du message CO-ATM.
 * Seul le superviseur sollicité peut répondre ; au-delà de 10 minutes, la demande est refusée.
 */
async function handleSupervisorAnswer(interaction, [draftId, requestId], answer) {
  const draft = isValidObjectId(draftId) ? await AtmDraft.findById(draftId) : null;
  const request = draft?.supervisorRequest;
  if (!request || request.id !== requestId || request.status !== 'pending') {
    return interaction.reply(ephemeralText(`${EMOJI.INFO} Cette demande de supervision n'est plus d'actualité.`));
  }
  if (interaction.user.id !== request.supervisorId) {
    return interaction.reply(ephemeralText(`${EMOJI.INTERDIT} Seul le superviseur sollicité peut répondre à cette demande.`));
  }

  const status = request.expiresAt <= new Date() ? 'expired' : answer;

  // Un superviseur ne peut pas être sur deux sessions en même temps.
  if (status === 'accepted') {
    const [conflict] = await findConflictingSessions(draft.guildId, request.supervisorId, draft.scheduledAt);
    if (conflict) {
      return interaction.reply(
        ephemeralText(
          `${EMOJI.INTERDIT} Tu es déjà sur une session à ce moment-là : ${sessionUrl(conflict)}\nTu ne peux pas superviser celle-ci : clique sur « Pas disponible ».`,
        ),
      );
    }
  }
  const updated = await resolveRequest(draft._id, requestId, status);
  if (!updated) return interaction.reply(ephemeralText(`${EMOJI.INFO} Cette demande de supervision n'est plus d'actualité.`));

  await interaction.update(renderSupervisionRequest(draft, updated.supervisorRequest));
  await notifyResolution(interaction.client, updated);
}

const handleSupervisorAccept = (interaction, args) => handleSupervisorAnswer(interaction, args, 'accepted');
const handleSupervisorRefuse = (interaction, args) => handleSupervisorAnswer(interaction, args, 'refused');

module.exports = { handleSupervisorAccept, handleSupervisorRefuse };
