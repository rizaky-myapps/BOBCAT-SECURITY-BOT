const { ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const { isValidObjectId } = require('mongoose');
const Patrol = require('../models/Patrol');
const PatrolPlace = require('../models/PatrolPlace');
const { config } = require('../config');
const { hasRole } = require('../atm/service');
const { sortPlaces } = require('../gestion/places');
const { AGENT_LIST_IDS } = require('../patrouille/agents');
const { currentVisit, fetchPatrolChannel, renderPatrolMessage } = require('../patrouille/message');
const { NAME_FIELD, PATROL_NAMES, getUsedPatrolNames } = require('../patrouille/modal');
const {
  ARRIVAL_FIELD,
  DEPARTURE_FIELD,
  REASON_FIELD,
  REASON_REQUIRED_AFTER_MINUTES,
  VISIT_LIMIT_MINUTES,
  buildLeaveModal,
  buildReasonModal,
  buildPlaceModal,
  getPickedPlaces,
} = require('../patrouille/placeModal');
const { HOUR, clockAfter, clockNear, formatClock, formatDuration, parseClock } = require('../patrouille/time');
const { toUnix } = require('../utils/date');
const { ephemeralText, textMessage } = require('../utils/v2');
const { logAction, who } = require('../utils/logger');
const { PRIORITY, enqueue } = require('../utils/queue');
const EMOJI = require('../emoji');

/** Validation du modal /patrouille : message de la patrouille dans le salon PDS patrouille. */
async function handlePatrolModal(interaction) {
  const { fields } = interaction;
  const [name] = fields.getStringSelectValues(NAME_FIELD);
  if (!PATROL_NAMES.includes(name)) return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Réponse invalide, réessaie.`));
  // Nom pris entre l'ouverture du modal et son envoi.
  if ((await getUsedPatrolNames(interaction.guildId)).includes(name)) {
    return interaction.reply(ephemeralText(`${EMOJI.ERREUR} La patrouille **${name}** est déjà en cours : relance /patrouille et choisis un autre nom.`));
  }

  const agents = [...new Set(AGENT_LIST_IDS.filter((id) => fields.fields.has(id)).flatMap((id) => fields.getStringSelectValues(id)))].filter(
    (userId) => userId !== interaction.user.id,
  );

  // La patrouille attend son tour dans la file des actions (priorité 2) : réponse différée.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const patrol = await Patrol.create({ guildId: interaction.guildId, name, creatorId: interaction.user.id, agents, startedAt: new Date() });
  let message;
  try {
    message = await enqueue(PRIORITY.POST, `Poster la patrouille ${name}`, async () => {
      const channel = await fetchPatrolChannel(interaction.client);
      return channel.send(renderPatrolMessage(interaction.guild, patrol));
    });
  } catch (error) {
    await Patrol.deleteOne({ _id: patrol._id }).catch(() => null);
    console.error('[Patrouille] Envoi impossible :', error);
    return interaction.editReply(textMessage(`${EMOJI.ERREUR} Impossible d'envoyer la patrouille : ${error.message}.`));
  }
  await Patrol.updateOne({ _id: patrol._id }, { $set: { channelId: message.channelId, messageId: message.id } });
  logAction('Patrouille', `${who(interaction)} : patrouille ${name} avec ${agents.length} agent(s) : ${message.url}`);
  return interaction.editReply(textMessage(`${EMOJI.SUCCES} Patrouille **${name}** envoyée dans <#${message.channelId}> : ${message.url}`));
}

/* ------------------------------------------------------------------ */
/* Boutons du message de la patrouille                                 */
/* ------------------------------------------------------------------ */

/** Agents de la patrouille (dont celui qui l'a lancée) et direction. */
const canManagePatrol = (interaction, patrol) =>
  interaction.user.id === patrol.creatorId || patrol.agents.includes(interaction.user.id) || hasRole(interaction.member, config.roles.direction);

/** Charge la patrouille en cours ; répond à l'utilisateur (et renvoie null) si elle ne peut pas être modifiée. */
async function loadPatrol(interaction, id) {
  const patrol = isValidObjectId(id) ? await Patrol.findById(id) : null;
  let error = null;
  if (!patrol) error = `${EMOJI.ERREUR} Cette patrouille est introuvable.`;
  else if (patrol.status === 'done') error = `${EMOJI.INFO} Cette patrouille est terminée.`;
  else if (patrol.status === 'cancelled') error = `${EMOJI.INFO} Cette patrouille a été annulée.`;
  else if (!canManagePatrol(interaction, patrol)) error = `${EMOJI.INTERDIT} Seuls les agents de la patrouille et la direction peuvent la gérer.`;
  if (!error) return patrol;
  await interaction.reply(ephemeralText(error));
  return null;
}

/** Enregistre la patrouille puis met à jour son message ; refus si un autre agent l'a modifiée en même temps. */
async function savePatrol(interaction, patrol, logText) {
  try {
    await patrol.save();
  } catch (error) {
    if (error.name !== 'VersionError') throw error;
    return interaction.reply(ephemeralText(`${EMOJI.ERREUR} La patrouille vient d'être modifiée par un autre agent : réessaie.`));
  }
  logAction('Patrouille', `${patrol.name} : ${logText} (${who(interaction)})`);
  return interaction.update(renderPatrolMessage(interaction.guild, patrol));
}

const reply = (interaction, text) => interaction.reply(ephemeralText(text));
const IN_PLACE = `${EMOJI.ERREUR} La patrouille est déjà sur un lieu : quitte-le d'abord (bouton « Quitter le lieu »).`;
const NO_PLACE = `${EMOJI.ERREUR} La patrouille n'est sur aucun lieu.`;

/** Lieux de patrouille du serveur, triés par nom. */
async function fetchPlaces(interaction) {
  const places = sortPlaces(await PatrolPlace.find({ guildId: interaction.guildId }));
  if (!places.length) await reply(interaction, `${EMOJI.ERREUR} Aucun lieu de patrouille : ajoute-les dans /gestion → Lieux de patrouille.`);
  return places;
}

/** « Ajouter un lieu » : entreprise et heure d'arrivée (déjà remplie avec l'heure actuelle). */
async function handleAddPlaceButton(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id);
  if (!patrol) return;
  if (currentVisit(patrol)) return reply(interaction, IN_PLACE);
  const places = await fetchPlaces(interaction);
  if (!places.length) return;
  return interaction.showModal(buildPlaceModal({ customId: `patrouille:addsub:${id}`, title: 'Ajouter un lieu', places, arrival: formatClock(new Date()) }));
}

/**
 * Lit l'entreprise et l'heure d'arrivée du modal « Ajouter un lieu » / « Modifier le lieu en cours ».
 * @returns {Promise<{ place?: object, arrivedAt?: Date, error?: string }>}
 */
async function readPlaceModal(interaction) {
  const picked = [...new Set(getPickedPlaces(interaction))];
  if (picked.length !== 1) return { error: `${EMOJI.ERREUR} Choisis une seule entreprise.` };
  const place = isValidObjectId(picked[0]) ? await PatrolPlace.findOne({ _id: picked[0], guildId: interaction.guildId }) : null;
  if (!place) return { error: `${EMOJI.ERREUR} Cette entreprise n'existe plus dans les lieux de patrouille.` };
  const clock = parseClock(interaction.fields.getTextInputValue(ARRIVAL_FIELD));
  if (!clock) return { error: `${EMOJI.ERREUR} Heure d'arrivée invalide : écris-la comme \`19h05\`.` };
  return { place, arrivedAt: clockNear(clock) };
}

const placeData = (place) => ({ placeId: place._id, name: place.name, emoji: place.emoji ?? null });

async function handleAddPlaceModal(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id);
  if (!patrol) return;
  if (currentVisit(patrol)) return reply(interaction, IN_PLACE);
  const { place, arrivedAt, error } = await readPlaceModal(interaction);
  if (error) return reply(interaction, error);
  patrol.visits.push({ ...placeData(place), arrivedAt });
  return savePatrol(interaction, patrol, `arrivée à ${place.name} à ${formatClock(arrivedAt)}`);
}

/** « Modifier le lieu en cours » : même modal, avec l'entreprise et l'heure d'arrivée actuelles. */
async function handleEditPlaceButton(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id);
  if (!patrol) return;
  const visit = currentVisit(patrol);
  if (!visit) return reply(interaction, NO_PLACE);
  const places = await fetchPlaces(interaction);
  if (!places.length) return;
  return interaction.showModal(
    buildPlaceModal({
      customId: `patrouille:editsub:${id}`,
      title: 'Modifier le lieu en cours',
      places,
      selectedId: visit.placeId,
      arrival: formatClock(visit.arrivedAt),
    }),
  );
}

async function handleEditPlaceModal(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id);
  if (!patrol) return;
  const visit = currentVisit(patrol);
  if (!visit) return reply(interaction, NO_PLACE);
  const { place, arrivedAt, error } = await readPlaceModal(interaction);
  if (error) return reply(interaction, error);
  const before = visit.name;
  Object.assign(visit, placeData(place), { arrivedAt });
  return savePatrol(interaction, patrol, `lieu en cours modifié : ${before} → ${place.name} (arrivée ${formatClock(arrivedAt)})`);
}

/** « Quitter le lieu » : heure de départ (déjà remplie) et raison du dépassement des 30 minutes. */
async function handleLeavePlaceButton(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id);
  if (!patrol) return;
  const visit = currentVisit(patrol);
  if (!visit) return reply(interaction, NO_PLACE);
  return interaction.showModal(buildLeaveModal({ customId: `patrouille:leavesub:${id}`, placeName: visit.name, departure: formatClock(new Date()) }));
}

/**
 * Départ du lieu : temps réel passé entre l'arrivée et le départ. Au-delà de 35 minutes (marge sur les 30
 * réglementaires), la raison du dépassement est obligatoire : le message de refus propose de l'indiquer sans
 * ressaisir l'heure de départ.
 */
async function handleLeavePlaceModal(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id);
  if (!patrol) return;
  const visit = currentVisit(patrol);
  if (!visit) return reply(interaction, NO_PLACE);

  const clock = parseClock(interaction.fields.getTextInputValue(DEPARTURE_FIELD));
  if (!clock) return reply(interaction, `${EMOJI.ERREUR} Heure de départ invalide : écris-la comme \`19h35\`.\nLe départ n'a pas été enregistré.`);
  const leftAt = clockAfter(clock, visit.arrivedAt);
  if (leftAt - visit.arrivedAt > 12 * HOUR) {
    return reply(
      interaction,
      `${EMOJI.ERREUR} L'heure de départ (\`${formatClock(leftAt)}\`) est avant l'heure d'arrivée (\`${formatClock(visit.arrivedAt)}\`).\nLe départ n'a pas été enregistré.`,
    );
  }
  const reason = interaction.fields.getTextInputValue(REASON_FIELD)?.trim() || null;
  const spent = leftAt - visit.arrivedAt;
  if (spent > REASON_REQUIRED_AFTER_MINUTES * 60000 && !reason) {
    const message = textMessage(
      `${EMOJI.ERREUR} La patrouille est restée **${formatDuration(spent)}** sur **${visit.name}** (départ \`${formatClock(leftAt)}\`) : indique la raison du dépassement des ${VISIT_LIMIT_MINUTES} minutes réglementaires.\nLe départ n'a pas encore été enregistré.`,
      {
        buttons: [
          new ButtonBuilder()
            .setCustomId(`patrouille:reason:${id}:${toUnix(visit.arrivedAt)}:${toUnix(leftAt)}`)
            .setStyle(ButtonStyle.Primary)
            .setLabel('Indiquer la raison du dépassement'),
        ],
      },
    );
    return interaction.reply({ ...message, flags: message.flags | MessageFlags.Ephemeral });
  }
  Object.assign(visit, { leftAt, reason });
  return savePatrol(interaction, patrol, `départ de ${visit.name} à ${formatClock(leftAt)} (${formatDuration(spent)})`);
}

/**
 * Lieu en cours encore celui pour lequel le départ a été saisi (bouton « Indiquer la raison du dépassement ») ;
 * répond à l'utilisateur (et renvoie null) sinon.
 */
async function loadLeavingVisit(interaction, id, arrivedUnix) {
  const patrol = await loadPatrol(interaction, id);
  if (!patrol) return null;
  const visit = currentVisit(patrol);
  if (!visit || String(toUnix(visit.arrivedAt)) !== arrivedUnix) {
    await reply(interaction, `${EMOJI.ERREUR} Le lieu en cours a changé : utilise à nouveau « Quitter le lieu » sur le message de la patrouille.`);
    return null;
  }
  return { patrol, visit };
}

/** « Indiquer la raison du dépassement » : modal avec seulement la raison. */
async function handleReasonButton(interaction, [id, arrivedUnix, leftUnix]) {
  const loaded = await loadLeavingVisit(interaction, id, arrivedUnix);
  if (!loaded) return;
  const spent = Number(leftUnix) * 1000 - loaded.visit.arrivedAt.getTime();
  return interaction.showModal(
    buildReasonModal({ customId: `patrouille:reasonsub:${id}:${arrivedUnix}:${leftUnix}`, placeName: loaded.visit.name, spent: formatDuration(spent) }),
  );
}

/** Raison indiquée : départ enregistré avec l'heure déjà saisie, message de la patrouille mis à jour. */
async function handleReasonModal(interaction, [id, arrivedUnix, leftUnix]) {
  const loaded = await loadLeavingVisit(interaction, id, arrivedUnix);
  if (!loaded) return;
  const { patrol, visit } = loaded;
  const reason = interaction.fields.getTextInputValue(REASON_FIELD)?.trim();
  if (!reason) return reply(interaction, `${EMOJI.ERREUR} Indique la raison du dépassement.`);
  const leftAt = new Date(Number(leftUnix) * 1000);
  const spent = leftAt - visit.arrivedAt;
  Object.assign(visit, { leftAt, reason });
  try {
    await patrol.save();
  } catch (error) {
    if (error.name !== 'VersionError') throw error;
    return reply(interaction, `${EMOJI.ERREUR} La patrouille vient d'être modifiée par un autre agent : réessaie.`);
  }
  logAction('Patrouille', `${patrol.name} : départ de ${visit.name} à ${formatClock(leftAt)} (${formatDuration(spent)}, raison indiquée) (${who(interaction)})`);
  if (patrol.channelId && patrol.messageId) {
    try {
      const channel = await interaction.client.channels.fetch(patrol.channelId);
      await channel.messages.edit(patrol.messageId, renderPatrolMessage(interaction.guild, patrol));
    } catch (error) {
      console.error('[Patrouille] Mise à jour du message impossible :', error);
    }
  }
  return interaction.update(
    textMessage(`${EMOJI.SUCCES} Départ de **${visit.name}** enregistré à \`${formatClock(leftAt)}\` (${formatDuration(spent)}), avec la raison du dépassement.`),
  );
}

/** « Annuler la patrouille » (aucune entreprise renseignée) : confirmation Oui / Non. */
async function handleCancelButton(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id);
  if (!patrol) return;
  if (patrol.visits.length) return reply(interaction, `${EMOJI.ERREUR} Une entreprise a déjà été renseignée : la patrouille ne peut plus être annulée.`);
  const message = textMessage(
    `## ${EMOJI.ATTENTION} Annuler la patrouille ${patrol.name} ?\nEs-tu sûr de vouloir annuler la patrouille ? Son message sera supprimé.`,
    {
      buttons: [
        new ButtonBuilder().setCustomId(`patrouille:cancelyes:${id}`).setStyle(ButtonStyle.Danger).setLabel('Oui'),
        new ButtonBuilder().setCustomId('patrouille:cancelno').setStyle(ButtonStyle.Secondary).setLabel('Non'),
      ],
    },
  );
  return interaction.reply({ ...message, flags: message.flags | MessageFlags.Ephemeral });
}

/** « Oui » : patrouille annulée, son message est supprimé. */
async function handleCancelConfirm(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id);
  if (!patrol) return;
  if (patrol.visits.length) return reply(interaction, `${EMOJI.ERREUR} Une entreprise a déjà été renseignée : la patrouille ne peut plus être annulée.`);
  patrol.status = 'cancelled';
  patrol.endedAt = new Date();
  try {
    await patrol.save();
  } catch (error) {
    if (error.name !== 'VersionError') throw error;
    return reply(interaction, `${EMOJI.ERREUR} La patrouille vient d'être modifiée par un autre agent : réessaie.`);
  }
  if (patrol.channelId && patrol.messageId) {
    try {
      const channel = await interaction.client.channels.fetch(patrol.channelId);
      await channel.messages.delete(patrol.messageId);
    } catch (error) {
      if (error.code !== 10008) console.error('[Patrouille] Suppression du message impossible :', error);
    }
  }
  logAction('Patrouille', `${patrol.name} annulée par ${who(interaction)} : message supprimé`);
  return interaction.update(textMessage(`${EMOJI.SUPPRESSION} Patrouille **${patrol.name}** annulée : son message a été supprimé.`));
}

/** « Non » : la patrouille continue. */
const handleCancelAbort = (interaction) => interaction.update(textMessage(`${EMOJI.RETOUR} La patrouille n'est pas annulée.`));

/** « Terminer la patrouille » (au moins une entreprise, aucun lieu en cours) : heure de fin, boutons retirés. */
async function handleEndButton(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id);
  if (!patrol) return;
  if (!patrol.visits.length) return reply(interaction, `${EMOJI.ERREUR} Aucune entreprise renseignée : annule la patrouille à la place.`);
  if (currentVisit(patrol)) return reply(interaction, `${EMOJI.ERREUR} La patrouille est encore sur un lieu : quitte-le d'abord (bouton « Quitter le lieu »).`);
  patrol.status = 'done';
  patrol.endedAt = new Date();
  return savePatrol(interaction, patrol, `terminée à ${formatClock(patrol.endedAt)} (${patrol.visits.length} lieu(x))`);
}

module.exports = {
  handlePatrolModal,
  handleAddPlaceButton,
  handleAddPlaceModal,
  handleEditPlaceButton,
  handleEditPlaceModal,
  handleLeavePlaceButton,
  handleLeavePlaceModal,
  handleReasonButton,
  handleReasonModal,
  handleCancelButton,
  handleCancelConfirm,
  handleCancelAbort,
  handleEndButton,
};
