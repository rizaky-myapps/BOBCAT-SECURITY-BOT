const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const { isValidObjectId } = require('mongoose');
const Patrol = require('../models/Patrol');
const { archivePatrol, deletePatrol, findPatrol, restorePatrol } = require('../patrouille/store');
const PatrolPlace = require('../models/PatrolPlace');
const { config } = require('../config');
const { hasRole } = require('../atm/service');
const { isEmoji, sortPlaces } = require('../gestion/places');
const { findAgentsByMatricule, formatMatricule, getMatricule, listEmployees, parseMatricules } = require('../patrouille/agents');
const { currentVisit, fetchPatrolChannel, renderPatrolMessage } = require('../patrouille/message');
const {
  AGENTS_FIELD,
  MAX_PATROL_AGENTS,
  NAME_FIELD,
  PATROL_NAMES,
  busyAgentsMessage,
  getOpenPatrolsByMember,
  getUsedPatrolNames,
} = require('../patrouille/modal');
const {
  ARRIVAL_FIELD,
  DEPARTURE_FIELD,
  REASON_FIELD,
  REASON_REQUIRED_AFTER_MINUTES,
  VISIT_LIMIT_MINUTES,
  buildFixModal,
  buildLeaveModal,
  buildPlaceModal,
  buildReasonModal,
  getPickedPlaces,
} = require('../patrouille/placeModal');
const { HOUR, clockAfter, clockNear, formatClock, formatDuration, parseClock } = require('../patrouille/time');
const { toUnix } = require('../utils/date');
const { ephemeralText, separator, textMessage } = require('../utils/v2');
const { logAction, who } = require('../utils/logger');
const { logChange } = require('../utils/logs');
const { PRIORITY, enqueue } = require('../utils/queue');
const EMOJI = require('../emoji');

/** Bandeau rouge du message de dépassement. */
const OVERRUN_COLOR = 0xed4245;

/* ------------------------------------------------------------------ */
/* Création                                                            */
/* ------------------------------------------------------------------ */

/** Validation du modal /patrouille : message de la patrouille dans le salon PDS patrouille. */
/**
 * Matricules écrits dans le modal (sans celui de la personne qui lance la patrouille) → { matricules } ou { error }.
 */
function readMatricules(interaction) {
  const text = interaction.fields.fields.get(AGENTS_FIELD)?.value ?? '';
  const own = interaction.member ? getMatricule(interaction.member) : null;
  const matricules = parseMatricules(text).filter((matricule) => matricule !== own);
  if (!matricules.length && /[^\s,;.\-/]/.test(text) && !/\d/.test(text)) {
    return { error: 'Écris les matricules des agents en chiffres, par exemple `22, 07, 14`.' };
  }
  if (matricules.length > MAX_PATROL_AGENTS) {
    return { error: `${MAX_PATROL_AGENTS} agents maximum par patrouille (4 avec toi) : tu as écrit ${matricules.length} matricules.` };
  }
  return { matricules };
}

/**
 * Agents présents d'après les matricules (pseudo de serveur « [22] • Yvick Waler ») et les agents choisis dans la
 * liste pour les matricules introuvables (dans l'ordre) → { agents }, { error }, ou { missing, chosen } : matricule
 * introuvable à faire choisir (chosen : agents déjà retenus).
 * @param {number[]} matricules
 * @param {string[]} picked
 */
function resolveAgents(interaction, matricules, picked) {
  const { found, missing, duplicates } = findAgentsByMatricule(interaction.guild, matricules);
  if (duplicates.size) {
    return {
      error: [...duplicates]
        .map(
          ([matricule, members]) =>
            `Plusieurs employés ont le matricule **${formatMatricule(matricule)}** : ${members.map((m) => `<@${m.id}>`).join(', ')}.`,
        )
        .join('\n'),
    };
  }
  const chosen = [...new Set([...[...found.values()].map((member) => member.id), ...picked])].filter((userId) => userId !== interaction.user.id);
  if (missing.length > picked.length) return { missing: missing[picked.length], chosen };
  return { agents: chosen };
}

/** Menus de 25 employés au plus (limite Discord), 15 menus au plus (limite de composants d'un message). */
const MAX_PICK_MENUS = 15;

/**
 * Matricule introuvable (bandeau rouge) : liste des employés pour choisir l'agent qui a ce matricule. Le choix
 * (menu « patrouille:pick ») reprend le lancement de la patrouille.
 */
function missingAgentMessage(interaction, name, matricules, picked, missing, chosen) {
  const employees = listEmployees(interaction.guild).filter((member) => member.id !== interaction.user.id && !chosen.includes(member.id));
  const matricule = `**${formatMatricule(missing)}**`;
  const container = new ContainerBuilder()
    .setAccentColor(OVERRUN_COLOR)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        employees.length
          ? `Aucun employé n'a le matricule ${matricule} dans son pseudo de serveur.\nSélectionne l'agent qui a le matricule ${matricule} :`
          : `Aucun employé n'a le matricule ${matricule} dans son pseudo de serveur.\nAucun autre employé à proposer : la patrouille n'a pas été lancée.`,
      ),
    );
  const menus = [];
  for (let start = 0; start < employees.length && menus.length < MAX_PICK_MENUS; start += 25) menus.push(employees.slice(start, start + 25));
  menus.forEach((members, k) => {
    container.addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`patrouille:pick:${name}:${matricules.join('.')}:${picked.join('.')}:${k}`)
          .setPlaceholder(menus.length > 1 ? `Employés ${k * 25 + 1} à ${k * 25 + members.length}` : "Sélectionne l'agent")
          .addOptions(members.map((member) => ({ label: member.displayName.slice(0, 100), value: member.id }))),
      ),
    );
  });
  return { flags: MessageFlags.IsComponentsV2, components: [separator(), container, separator()], allowedMentions: { parse: [] } };
}

/** Réponse au lancement : modal → nouveau message éphémère ; menu du message éphémère → ce message est remplacé. */
const respond = (interaction, message) => (interaction.isMessageComponent() ? interaction.update(message) : interaction.reply(ephemeral(message)));

/**
 * Lance la patrouille (modal /patrouille, ou choix d'un agent pour un matricule introuvable) : nom encore libre,
 * agents retrouvés, personne déjà sur une autre patrouille ouverte.
 */
async function startPatrol(interaction, name, matricules, picked) {
  const fail = (text) => respond(interaction, textMessage(`${EMOJI.ERREUR} ${text}`));
  if (!PATROL_NAMES.includes(name)) return fail('Réponse invalide, réessaie.');
  // Nom pris entre l'ouverture du modal et son envoi.
  if ((await getUsedPatrolNames(interaction.guildId)).includes(name)) {
    return fail(`La patrouille **${name}** est déjà en cours : relance /patrouille et choisis un autre nom.`);
  }
  const resolved = resolveAgents(interaction, matricules, picked);
  if (resolved.error) return fail(`${resolved.error}\nLa patrouille n'a pas été lancée.`);
  if (resolved.missing !== undefined) {
    return respond(interaction, missingAgentMessage(interaction, name, matricules, picked, resolved.missing, resolved.chosen));
  }
  const { agents } = resolved;
  // Un agent ne peut être que sur une patrouille ouverte à la fois.
  const byMember = await getOpenPatrolsByMember(interaction.guildId);
  const own = byMember.get(interaction.user.id);
  if (own) return fail(`Tu as déjà une patrouille ouverte (**${own.name}**) : tu ne peux pas en ouvrir une deuxième.`);
  const busy = busyAgentsMessage(byMember, agents);
  if (busy) return fail(`${busy}\nLa patrouille n'a pas été lancée.`);

  // La patrouille attend son tour dans la file des actions (priorité 2) : réponse différée.
  if (interaction.isMessageComponent()) await interaction.deferUpdate();
  else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const startedAt = new Date();
  const patrol = await Patrol.create({
    guildId: interaction.guildId,
    name,
    creatorId: interaction.user.id,
    agents,
    startedAt,
    history: [{ at: startedAt, userId: interaction.user.id, text: 'a lancé la patrouille' }],
  });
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

async function handlePatrolModal(interaction) {
  const [name] = interaction.fields.getStringSelectValues(NAME_FIELD);
  const { matricules, error } = readMatricules(interaction);
  if (error) return interaction.reply(ephemeralText(`${EMOJI.ERREUR} ${error}\nLa patrouille n'a pas été lancée.`));
  return startPatrol(interaction, name, matricules, []);
}

/** Agent choisi pour un matricule introuvable : lancement repris (matricule introuvable suivant, s'il y en a un). */
async function handlePickAgent(interaction, [name, matricules, picked]) {
  const userId = interaction.values[0];
  const member = interaction.guild.members.cache.get(userId);
  if (!member?.roles.cache.has(config.roles.employees)) {
    return interaction.update(textMessage(`${EMOJI.ERREUR} <@${userId}> n'a plus le rôle employés : relance /patrouille.`));
  }
  const toList = (value) => (value ? value.split('.') : []);
  return startPatrol(interaction, name, toList(matricules).map(Number), [...toList(picked), userId]);
}

/* ------------------------------------------------------------------ */
/* Réponses                                                            */
/* ------------------------------------------------------------------ */

const ephemeral = (message) => ({ ...message, flags: message.flags | MessageFlags.Ephemeral });
const reply = (interaction, text) => interaction.reply(ephemeralText(text));
/** L'action vient d'un bouton (ou d'un modal ouvert par un bouton) du message de la patrouille. */
const fromPatrolMessage = (interaction, patrol) => Boolean(interaction.message) && interaction.message.id === patrol.messageId;

/** Message éphémère (confirmation) : remplace le message éphémère d'où vient l'action, sinon nouveau message. */
const prompt = (interaction, patrol, message) =>
  interaction.message && !fromPatrolMessage(interaction, patrol) ? interaction.update(message) : interaction.reply(ephemeral(message));

/** Confirmation Oui / Non. */
const confirmMessage = (content, yesId, noId) =>
  textMessage(content, {
    buttons: [
      new ButtonBuilder().setCustomId(yesId).setStyle(ButtonStyle.Danger).setLabel('Oui'),
      new ButtonBuilder().setCustomId(noId).setStyle(ButtonStyle.Secondary).setLabel('Non'),
    ],
  });

/** Met à jour le message de la patrouille dans le salon PDS patrouille. */
async function refreshPatrolMessage(interaction, patrol) {
  if (!patrol.channelId || !patrol.messageId) return;
  try {
    const channel = await interaction.client.channels.fetch(patrol.channelId);
    await channel.messages.edit(patrol.messageId, renderPatrolMessage(interaction.guild, patrol));
  } catch (error) {
    if (error.code !== 10008) console.error('[Patrouille] Mise à jour du message impossible :', error);
  }
}

/** Ajoute une ligne à l'historique (bouton 👁️). */
const track = (patrol, interaction, text) => patrol.history.push({ at: new Date(), userId: interaction.user.id, text });

const VERSION_ERROR = `${EMOJI.ERREUR} La patrouille vient d'être modifiée par un autre agent : réessaie.`;

/** Lien du message de la patrouille (ligne de log), ou null. */
const patrolLink = (patrol) =>
  patrol.channelId && patrol.messageId
    ? `> **Patrouille :** https://discord.com/channels/${patrol.guildId}/${patrol.channelId}/${patrol.messageId}`
    : null;

/**
 * Enregistre la patrouille (et l'action dans l'historique), puis met à jour son message. Action faite depuis un
 * message éphémère (confirmation, rappel) : ce message affiche `done`. `log` : action envoyée dans le salon des logs.
 * `persist` : enregistrement (par défaut, dans sa collection actuelle) ; renvoie la patrouille enregistrée.
 * `after` : réponse à la place de `done` (le message de la patrouille est alors mis à jour à part).
 * @param {{ text: string, done: string, log?: { action: string, details?: string[] }, persist?: Function, after?: Function }} options
 */
async function savePatrol(interaction, patrol, { text, done, log, persist = (doc) => doc.save(), after }) {
  track(patrol, interaction, text);
  try {
    patrol = await persist(patrol);
  } catch (error) {
    // Modifiée entre-temps, ou réouverte deux fois en même temps.
    if (error.name !== 'VersionError' && error.code !== 11000) throw error;
    return reply(interaction, VERSION_ERROR);
  }
  logAction('Patrouille', `${patrol.name} : ${who(interaction)} ${text.replace(/\*\*|`/g, '')}`);
  if (log) logChange(interaction, log.action, [...(log.details ?? []), patrolLink(patrol)].filter(Boolean));
  if (after) {
    await refreshPatrolMessage(interaction, patrol);
    return after(patrol);
  }
  if (fromPatrolMessage(interaction, patrol)) return interaction.update(renderPatrolMessage(interaction.guild, patrol));
  await refreshPatrolMessage(interaction, patrol);
  const message = textMessage(`${EMOJI.SUCCES} ${done}`);
  return interaction.message ? interaction.update(message) : interaction.reply(ephemeral(message));
}

/* ------------------------------------------------------------------ */
/* Droits : agents de la patrouille et direction                       */
/* ------------------------------------------------------------------ */

const isMember = (patrol, userId) => patrol.creatorId === userId || patrol.agents.includes(userId);

/** Autre patrouille en cours dont le membre fait partie, ou null. */
async function findOwnOpenPatrol(patrol, userId) {
  return (await getOpenPatrolsByMember(patrol.guildId, patrol._id)).get(userId) ?? null;
}

/**
 * Agents de la patrouille : oui. Direction : oui, sauf si elle est sur une autre patrouille en cours (il faut
 * alors confirmer une fois, et la confirmation est gardée pour cette patrouille). Les autres : non.
 * @returns {Promise<'ok'|'denied'|{ own: object }>}
 */
async function checkAccess(interaction, patrol) {
  const userId = interaction.user.id;
  if (isMember(patrol, userId) || patrol.managers.includes(userId)) return 'ok';
  if (!hasRole(interaction.member, config.roles.direction)) return 'denied';
  const own = await findOwnOpenPatrol(patrol, userId);
  return own ? { own } : 'ok';
}

/** Statut attendu pour l'action → message si la patrouille n'a pas ce statut. */
function statusError(patrol, expected) {
  if (patrol.status === expected) return null;
  if (patrol.status === 'cancelled') return `${EMOJI.INFO} Cette patrouille a été annulée.`;
  if (patrol.status === 'done') return `${EMOJI.INFO} Cette patrouille est terminée.`;
  return `${EMOJI.INFO} Cette patrouille est déjà ouverte.`;
}

/**
 * Charge la patrouille pour une action ; répond à l'utilisateur (et renvoie null) si elle n'est pas possible.
 * @param {'add'|'edit'|'leave'|'fix'|'cancel'|'end'|'reopen'} action Action refaite si la direction confirme vouloir gérer la patrouille.
 */
async function loadPatrol(interaction, id, action, { status = 'in_progress' } = {}) {
  const patrol = await findPatrol(id);
  const error = patrol ? statusError(patrol, status) : `${EMOJI.ERREUR} Cette patrouille est introuvable.`;
  if (error) {
    await reply(interaction, error);
    return null;
  }
  const access = await checkAccess(interaction, patrol);
  if (access === 'ok') return patrol;
  if (access === 'denied') {
    await reply(interaction, `${EMOJI.INTERDIT} Seuls les agents de la patrouille et la direction peuvent la gérer.`);
    return null;
  }
  await prompt(
    interaction,
    patrol,
    textMessage(
      `## ${EMOJI.ATTENTION} Cette patrouille n'est pas la tienne\nTu es sur la patrouille **${access.own.name}** (en cours) et tu essaies de gérer la patrouille **${patrol.name}**. Veux-tu vraiment la gérer ?`,
      {
        buttons: [
          new ButtonBuilder().setCustomId(`patrouille:grant:${id}:${action}`).setStyle(ButtonStyle.Primary).setLabel('Oui'),
          new ButtonBuilder().setCustomId('patrouille:grantno').setStyle(ButtonStyle.Secondary).setLabel('Non'),
        ],
      },
    ),
  );
  return null;
}

/* ------------------------------------------------------------------ */
/* Lieux                                                               */
/* ------------------------------------------------------------------ */

const IN_PLACE = `${EMOJI.ERREUR} La patrouille est déjà sur un lieu : quitte-le d'abord (bouton « Quitter le lieu »).`;
const NO_PLACE = `${EMOJI.ERREUR} La patrouille n'est sur aucun lieu.`;

/** Lieux de patrouille du serveur, triés par nom. */
async function fetchPlaces(interaction) {
  const places = sortPlaces(await PatrolPlace.find({ guildId: interaction.guildId }));
  if (!places.length) await reply(interaction, `${EMOJI.ERREUR} Aucun lieu de patrouille : ajoute-les dans /gestion → Lieu de patrouille.`);
  return places;
}

/** « Ajouter un lieu » : entreprise et heure d'arrivée (déjà remplie avec l'heure actuelle). */
async function handleAddPlaceButton(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id, 'add');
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
  const patrol = await loadPatrol(interaction, id, 'add');
  if (!patrol) return;
  if (currentVisit(patrol)) return reply(interaction, IN_PLACE);
  const { place, arrivedAt, error } = await readPlaceModal(interaction);
  if (error) return reply(interaction, error);
  patrol.visits.push({ ...placeData(place), arrivedAt });
  const arrival = `arrivée \`${formatClock(arrivedAt)}\``;
  return savePatrol(interaction, patrol, { text: `a ajouté **${place.name}** (${arrival})`, done: `Lieu **${place.name}** ajouté (${arrival}).` });
}

/** « Modifier le lieu en cours » : même modal, avec l'entreprise et l'heure d'arrivée actuelles. */
async function handleEditPlaceButton(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id, 'edit');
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
  const patrol = await loadPatrol(interaction, id, 'edit');
  if (!patrol) return;
  const visit = currentVisit(patrol);
  if (!visit) return reply(interaction, NO_PLACE);
  const { place, arrivedAt, error } = await readPlaceModal(interaction);
  if (error) return reply(interaction, error);
  const before = `**${visit.name}** (arrivée \`${formatClock(visit.arrivedAt)}\`)`;
  const after = `**${place.name}** (arrivée \`${formatClock(arrivedAt)}\`)`;
  Object.assign(visit, placeData(place), { arrivedAt });
  return savePatrol(interaction, patrol, { text: `a modifié le lieu en cours : ${before} → ${after}`, done: `Lieu en cours modifié : ${after}.` });
}

/** « Quitter le lieu » : heure de départ (déjà remplie) et raison du dépassement des 30 minutes. */
async function handleLeavePlaceButton(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id, 'leave');
  if (!patrol) return;
  const visit = currentVisit(patrol);
  if (!visit) return reply(interaction, NO_PLACE);
  return interaction.showModal(buildLeaveModal({ customId: `patrouille:leavesub:${id}`, placeName: visit.name, departure: formatClock(new Date()) }));
}

/** Confirmation affichée après le départ : 'end' (« Terminer la patrouille »), 'dead' (« Non, elle est finie »). */
const AFTER_LEAVE = {
  end: (patrol, intro) => endConfirmMessage(patrol, intro),
  dead: (patrol, intro) => deadConfirmMessage(patrol, intro),
};

/**
 * Départ enregistré : temps passé, raison du dépassement s'il y en a une. `then` = 'end' ou 'dead' (bouton
 * utilisé avec un lieu en cours) : la confirmation correspondante est affichée ensuite, visible seulement par soi.
 */
function leave(interaction, patrol, visit, leftAt, reason, then) {
  const spent = formatDuration(leftAt - visit.arrivedAt);
  Object.assign(visit, { leftAt, reason });
  const departure = `départ \`${formatClock(leftAt)}\`, ${spent}`;
  const done = `Départ de **${visit.name}** enregistré (${departure})${reason ? ', avec la raison du dépassement' : ''}.`;
  return savePatrol(interaction, patrol, {
    text: `a quitté **${visit.name}** (${departure})${reason ? ` — raison du dépassement : ${reason}` : ''}`,
    done,
    after: AFTER_LEAVE[then]
      ? (saved) => {
          const message = AFTER_LEAVE[then](saved, `${EMOJI.SUCCES} ${done}`);
          // Modal « raison » ouvert depuis un message éphémère : remplacé ; sinon (message de la patrouille,
          // rappel dans le fil) : nouveau message éphémère.
          return interaction.customId.startsWith('patrouille:reasonsub:') ? interaction.update(message) : interaction.reply(ephemeral(message));
        }
      : undefined,
  });
}

/**
 * Départ du lieu : temps réel passé entre l'arrivée et le départ. Au-delà de 35 minutes (marge sur les 30),
 * la raison du dépassement est obligatoire : le message (bandeau rouge) propose de l'indiquer sans ressaisir
 * l'heure de départ.
 */
async function handleLeavePlaceModal(interaction, [id, then]) {
  const patrol = await loadPatrol(interaction, id, 'leave');
  if (!patrol) return;
  const visit = currentVisit(patrol);
  if (!visit) return reply(interaction, NO_PLACE);

  const clock = parseClock(interaction.fields.getTextInputValue(DEPARTURE_FIELD));
  if (!clock) return reply(interaction, `${EMOJI.ERREUR} Heure de départ invalide : écris-la comme \`19h35\`.`);
  const leftAt = clockAfter(clock, visit.arrivedAt);
  if (leftAt - visit.arrivedAt > 12 * HOUR) {
    return reply(
      interaction,
      `${EMOJI.ERREUR} L'heure de départ (\`${formatClock(leftAt)}\`) est avant l'heure d'arrivée (\`${formatClock(visit.arrivedAt)}\`).`,
    );
  }
  const reason = interaction.fields.getTextInputValue(REASON_FIELD)?.trim() || null;
  const spent = leftAt - visit.arrivedAt;
  if (spent > REASON_REQUIRED_AFTER_MINUTES * 60000 && !reason) {
    return interaction.reply(
      ephemeral(
        overrunMessage(
          `La patrouille est restée **${formatDuration(spent)}** sur **${visit.name}** (départ \`${formatClock(leftAt)}\`) : indique la raison du dépassement des ${VISIT_LIMIT_MINUTES} minutes.`,
          `patrouille:reason:${id}:${toUnix(visit.arrivedAt)}:${toUnix(leftAt)}${AFTER_LEAVE[then] ? `:${then}` : ''}`,
        ),
      ),
    );
  }
  return leave(interaction, patrol, visit, leftAt, reason, then);
}

/**
 * Message (bandeau rouge) quand le temps passé sur un lieu dépasse la limite sans raison : bouton pour l'indiquer.
 * @param {string} content
 * @param {string} customId Bouton « Indiquer la raison du dépassement ».
 */
const overrunMessage = (content, customId) => ({
  flags: MessageFlags.IsComponentsV2,
  components: [
    separator(),
    new ContainerBuilder()
      .setAccentColor(OVERRUN_COLOR)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(content))
      .addActionRowComponents(
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(customId).setStyle(ButtonStyle.Primary).setLabel('Indiquer la raison du dépassement'),
        ),
      ),
    separator(),
  ],
  allowedMentions: { parse: [] },
});

/**
 * Lieu en cours encore celui pour lequel le départ a été saisi (bouton « Indiquer la raison du dépassement ») ;
 * répond à l'utilisateur (et renvoie null) sinon.
 */
async function loadLeavingVisit(interaction, id, arrivedUnix) {
  const patrol = await loadPatrol(interaction, id, 'leave');
  if (!patrol) return null;
  const visit = currentVisit(patrol);
  if (!visit || String(toUnix(visit.arrivedAt)) !== arrivedUnix) {
    await reply(interaction, `${EMOJI.ERREUR} Le lieu en cours a changé : utilise à nouveau « Quitter le lieu » sur le message de la patrouille.`);
    return null;
  }
  return { patrol, visit };
}

/** « Indiquer la raison du dépassement » : modal avec seulement la raison. */
async function handleReasonButton(interaction, [id, arrivedUnix, leftUnix, then]) {
  const loaded = await loadLeavingVisit(interaction, id, arrivedUnix);
  if (!loaded) return;
  const spent = Number(leftUnix) * 1000 - loaded.visit.arrivedAt.getTime();
  return interaction.showModal(
    buildReasonModal({
      customId: `patrouille:reasonsub:${id}:${arrivedUnix}:${leftUnix}${AFTER_LEAVE[then] ? `:${then}` : ''}`,
      placeName: loaded.visit.name,
      spent: formatDuration(spent),
    }),
  );
}

/** Raison indiquée : départ enregistré avec l'heure déjà saisie, message de la patrouille mis à jour. */
async function handleReasonModal(interaction, [id, arrivedUnix, leftUnix, then]) {
  const loaded = await loadLeavingVisit(interaction, id, arrivedUnix);
  if (!loaded) return;
  const reason = interaction.fields.getTextInputValue(REASON_FIELD)?.trim();
  if (!reason) return reply(interaction, `${EMOJI.ERREUR} Indique la raison du dépassement.`);
  return leave(interaction, loaded.patrol, loaded.visit, new Date(Number(leftUnix) * 1000), reason, then);
}

/* ------------------------------------------------------------------ */
/* Modifier un lieu terminé (erreur sur une heure)                     */
/* ------------------------------------------------------------------ */

/** Plage d'un lieu : « 19h10 → 19h50 (40 min) ». */
const visitRange = (visit) => `\`${formatClock(visit.arrivedAt)}\` → \`${formatClock(visit.leftAt)}\` (${formatDuration(visit.leftAt - visit.arrivedAt)})`;

/** « Modifier un lieu terminé » : choix du lieu (les 25 derniers lieux quittés). */
async function handleFixButton(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id, 'fix');
  if (!patrol) return;
  if (currentVisit(patrol)) return reply(interaction, IN_PLACE);
  const done = patrol.visits.map((visit, index) => ({ visit, index })).filter(({ visit }) => visit.leftAt).slice(-25);
  if (!done.length) return reply(interaction, `${EMOJI.ERREUR} Aucun lieu terminé à modifier.`);
  const select = new StringSelectMenuBuilder()
    .setCustomId(`patrouille:fixpick:${id}`)
    .setPlaceholder('Sélectionne le lieu à modifier')
    .addOptions(
      done.map(({ visit, index }) => {
        const option = {
          label: visit.name.slice(0, 100),
          description: visitRange(visit).replace(/`/g, ''),
          value: `${index}:${toUnix(visit.arrivedAt)}`,
        };
        if (visit.emoji && isEmoji(visit.emoji)) option.emoji = visit.emoji;
        return option;
      }),
    );
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Modifier un lieu terminé\nChoisis le lieu dont tu veux corriger les heures.'))
    .addActionRowComponents(new ActionRowBuilder().addComponents(select));
  return prompt(interaction, patrol, { flags: MessageFlags.IsComponentsV2, components: [separator(), container, separator()], allowedMentions: { parse: [] } });
}

/** Lieu terminé choisi, s'il n'a pas changé entre-temps ; répond à l'utilisateur (et renvoie null) sinon. */
async function loadFixVisit(interaction, id, index, arrivedUnix) {
  const patrol = await loadPatrol(interaction, id, 'fix');
  if (!patrol) return null;
  const visit = patrol.visits[Number(index)];
  if (!visit?.leftAt || String(toUnix(visit.arrivedAt)) !== arrivedUnix) {
    await reply(interaction, `${EMOJI.ERREUR} Ce lieu a été modifié entre-temps : recommence avec « Modifier un lieu terminé ».`);
    return null;
  }
  return { patrol, visit };
}

/** Lieu choisi : modal avec ses heures d'arrivée et de départ et sa raison du dépassement, déjà remplies. */
async function handleFixPick(interaction, [id]) {
  const [index, arrivedUnix] = interaction.values[0].split(':');
  const loaded = await loadFixVisit(interaction, id, index, arrivedUnix);
  if (!loaded) return;
  const { visit } = loaded;
  return interaction.showModal(
    buildFixModal({
      customId: `patrouille:fixsub:${id}:${index}:${arrivedUnix}`,
      visit,
      arrival: formatClock(visit.arrivedAt),
      departure: formatClock(visit.leftAt),
    }),
  );
}

/** Nouvelles heures du lieu terminé : temps passé recalculé ; raison obligatoire au-delà de 35 minutes. */
async function handleFixModal(interaction, [id, index, arrivedUnix]) {
  const loaded = await loadFixVisit(interaction, id, index, arrivedUnix);
  if (!loaded) return;
  const { patrol, visit } = loaded;
  const arrivalClock = parseClock(interaction.fields.getTextInputValue(ARRIVAL_FIELD));
  const departureClock = parseClock(interaction.fields.getTextInputValue(DEPARTURE_FIELD));
  if (!arrivalClock || !departureClock) return reply(interaction, `${EMOJI.ERREUR} Heure invalide : écris-la comme \`19h05\`.`);
  const arrivedAt = clockNear(arrivalClock, visit.arrivedAt);
  const leftAt = clockAfter(departureClock, arrivedAt);
  if (leftAt - arrivedAt > 12 * HOUR) {
    return reply(interaction, `${EMOJI.ERREUR} L'heure de départ (\`${formatClock(leftAt)}\`) est avant l'heure d'arrivée (\`${formatClock(arrivedAt)}\`).`);
  }
  const reason = interaction.fields.getTextInputValue(REASON_FIELD)?.trim() || null;
  if (leftAt - arrivedAt > REASON_REQUIRED_AFTER_MINUTES * 60000 && !reason) {
    // Comme pour « Quitter le lieu » : bouton pour indiquer la raison, les heures saisies sont gardées.
    return prompt(
      interaction,
      patrol,
      overrunMessage(
        `La patrouille est restée **${formatDuration(leftAt - arrivedAt)}** sur **${visit.name}** (\`${formatClock(arrivedAt)}\` → \`${formatClock(leftAt)}\`) : indique la raison du dépassement des ${VISIT_LIMIT_MINUTES} minutes.`,
        `patrouille:fixreason:${id}:${index}:${arrivedUnix}:${toUnix(arrivedAt)}:${toUnix(leftAt)}`,
      ),
    );
  }
  return applyFix(interaction, patrol, visit, arrivedAt, leftAt, reason);
}

/** Heures (et raison) du lieu terminé enregistrées, message de la patrouille mis à jour. */
function applyFix(interaction, patrol, visit, arrivedAt, leftAt, reason) {
  const before = visitRange(visit);
  Object.assign(visit, { arrivedAt, leftAt, reason });
  const after = visitRange(visit);
  return savePatrol(interaction, patrol, {
    text: `a modifié le lieu terminé **${visit.name}** : ${before} devient ${after}${reason ? ` — raison du dépassement : ${reason}` : ''}`,
    done: `Lieu **${visit.name}** modifié : ${after}.`,
  });
}

/** « Indiquer la raison du dépassement » (lieu terminé modifié) : modal avec seulement la raison. */
async function handleFixReasonButton(interaction, [id, index, arrivedUnix, newArrivedUnix, newLeftUnix]) {
  const loaded = await loadFixVisit(interaction, id, index, arrivedUnix);
  if (!loaded) return;
  const spent = (Number(newLeftUnix) - Number(newArrivedUnix)) * 1000;
  return interaction.showModal(
    buildReasonModal({
      customId: `patrouille:fixreasonsub:${id}:${index}:${arrivedUnix}:${newArrivedUnix}:${newLeftUnix}`,
      placeName: loaded.visit.name,
      spent: formatDuration(spent),
    }),
  );
}

/** Raison indiquée : heures déjà saisies enregistrées avec la raison. */
async function handleFixReasonModal(interaction, [id, index, arrivedUnix, newArrivedUnix, newLeftUnix]) {
  const loaded = await loadFixVisit(interaction, id, index, arrivedUnix);
  if (!loaded) return;
  const reason = interaction.fields.getTextInputValue(REASON_FIELD)?.trim();
  if (!reason) return reply(interaction, `${EMOJI.ERREUR} Indique la raison du dépassement.`);
  const toDate = (unix) => new Date(Number(unix) * 1000);
  return applyFix(interaction, loaded.patrol, loaded.visit, toDate(newArrivedUnix), toDate(newLeftUnix), reason);
}

/* ------------------------------------------------------------------ */
/* Annuler / terminer / réouvrir                                       */
/* ------------------------------------------------------------------ */

const NOT_CANCELLABLE = `${EMOJI.ERREUR} Une entreprise a déjà été renseignée : la patrouille ne peut plus être annulée.`;

/** « Annuler la patrouille » (aucune entreprise renseignée) : confirmation Oui / Non. */
async function handleCancelButton(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id, 'cancel');
  if (!patrol) return;
  if (patrol.visits.length) return reply(interaction, NOT_CANCELLABLE);
  return prompt(
    interaction,
    patrol,
    confirmMessage(
      `## ${EMOJI.ATTENTION} Annuler la patrouille ${patrol.name} ?\nEs-tu sûr de vouloir annuler la patrouille ? Son message sera supprimé.`,
      `patrouille:cancelyes:${id}`,
      'patrouille:cancelno',
    ),
  );
}

/** « Oui » : patrouille annulée, son message est supprimé et elle est supprimée de la base. */
async function handleCancelConfirm(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id, 'cancel');
  if (!patrol) return;
  if (patrol.visits.length) return reply(interaction, NOT_CANCELLABLE);
  patrol.status = 'cancelled';
  patrol.endedAt = new Date();
  const threadId = patrol.inactivityThreadId;
  patrol.inactivityThreadId = null;
  track(patrol, interaction, 'a annulé la patrouille');
  try {
    await patrol.save();
  } catch (error) {
    if (error.name !== 'VersionError') throw error;
    return reply(interaction, VERSION_ERROR);
  }
  await removeCancelledPatrol(interaction, patrol);
  await deleteInactivityThread(interaction, patrol, threadId);
  return interaction.update(textMessage(`${EMOJI.SUPPRESSION} Patrouille **${patrol.name}** annulée : son message a été supprimé.`));
}

/** Patrouille annulée : son message est supprimé, elle est supprimée de la base (log dans le salon des logs). */
async function removeCancelledPatrol(interaction, patrol) {
  if (patrol.channelId && patrol.messageId) {
    try {
      const channel = await interaction.client.channels.fetch(patrol.channelId);
      await channel.messages.delete(patrol.messageId);
    } catch (error) {
      if (error.code !== 10008) console.error('[Patrouille] Suppression du message impossible :', error);
    }
  }
  await deletePatrol(patrol);
  logAction('Patrouille', `${patrol.name} annulée par ${who(interaction)} : message supprimé`);
  logChange(interaction, `a annulé la patrouille **${patrol.name}**`, [`> **Lancée le :** <t:${toUnix(patrol.startedAt)}:f> par <@${patrol.creatorId}>`]);
}

/** « Non » : la patrouille continue. */
const handleCancelAbort = (interaction) => interaction.update(textMessage(`${EMOJI.RETOUR} La patrouille n'est pas annulée.`));

/** Peut-on terminer la patrouille ? (au moins une entreprise, aucun lieu en cours) */
function endError(patrol) {
  if (!patrol.visits.length) return `${EMOJI.ERREUR} Aucune entreprise renseignée : annule la patrouille à la place.`;
  if (currentVisit(patrol)) return `${EMOJI.ERREUR} La patrouille est encore sur un lieu : quitte-le d'abord (bouton « Quitter le lieu »).`;
  return null;
}

/** Confirmation Oui / Non de fin de la patrouille (`intro` : ligne affichée au-dessus). */
const endConfirmMessage = (patrol, intro = null) =>
  confirmMessage(
    [intro, `## ${EMOJI.ATTENTION} Terminer la patrouille ${patrol.name} ?\nEs-tu sûr de vouloir terminer la patrouille ?`].filter(Boolean).join('\n'),
    `patrouille:endyes:${patrol._id}`,
    'patrouille:endno',
  );

/**
 * « Terminer la patrouille » : confirmation Oui / Non. Lieu en cours : modal « Quitter le lieu » d'abord, la
 * confirmation est affichée une fois le départ enregistré.
 */
async function handleEndButton(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id, 'end');
  if (!patrol) return;
  const visit = currentVisit(patrol);
  if (visit) {
    return interaction.showModal(buildLeaveModal({ customId: `patrouille:leavesub:${id}:end`, placeName: visit.name, departure: formatClock(new Date()) }));
  }
  const error = endError(patrol);
  if (error) return reply(interaction, error);
  return prompt(interaction, patrol, endConfirmMessage(patrol));
}

/** « Oui » : heure de fin, boutons de gestion retirés (il reste 👁️). */
async function handleEndConfirm(interaction, [id]) {
  const patrol = await loadPatrol(interaction, id, 'end');
  if (!patrol) return;
  const error = endError(patrol);
  if (error) return reply(interaction, error);
  patrol.status = 'done';
  patrol.endedAt = new Date();
  const threadId = patrol.inactivityThreadId;
  patrol.inactivityThreadId = null;
  return savePatrol(interaction, patrol, {
    text: 'a terminé la patrouille',
    persist: async (doc) => {
      await doc.save();
      await archivePatrol(doc);
      // Fil « toujours en cours ? » encore ouvert : supprimé.
      await deleteInactivityThread(interaction, doc, threadId);
      return doc;
    },
    done: `Patrouille **${patrol.name}** terminée à \`${formatClock(patrol.endedAt)}\`.`,
  });
}

/** « Non » : la patrouille continue. */
const handleEndAbort = (interaction) => interaction.update(textMessage(`${EMOJI.RETOUR} La patrouille n'est pas terminée.`));

/** « Réouvrir la patrouille » (clic droit sur son message) : de nouveau en cours, boutons de gestion réaffichés. */
async function reopenPatrol(interaction, id) {
  const patrol = await loadPatrol(interaction, id, 'reopen', { status: 'done' });
  if (!patrol) return;
  if ((await getUsedPatrolNames(interaction.guildId)).includes(patrol.name)) {
    return reply(interaction, `${EMOJI.ERREUR} Le nom **${patrol.name}** est utilisé par une autre patrouille en cours : impossible de réouvrir celle-ci.`);
  }
  // Un agent ne peut être que sur une patrouille ouverte à la fois.
  const busy = busyAgentsMessage(await getOpenPatrolsByMember(interaction.guildId, patrol._id), [patrol.creatorId, ...patrol.agents]);
  if (busy) return reply(interaction, `${EMOJI.ERREUR} ${busy}\nLa patrouille **${patrol.name}** n'a pas été réouverte.`);
  patrol.status = 'in_progress';
  patrol.endedAt = null;
  return savePatrol(interaction, patrol, {
    text: 'a réouvert la patrouille',
    done: `Patrouille **${patrol.name}** réouverte : ses boutons de gestion sont de nouveau affichés.`,
    log: { action: `a réouvert la patrouille **${patrol.name}**` },
    persist: restorePatrol,
  });
}

/* ------------------------------------------------------------------ */
/* Direction sur une autre patrouille : confirmation                   */
/* ------------------------------------------------------------------ */

/** « Oui » : la direction peut gérer cette patrouille (gardé pour toujours), puis l'action demandée est faite. */
async function handleGrantConfirm(interaction, [id, action]) {
  const patrol = await findPatrol(id);
  if (!patrol) return reply(interaction, `${EMOJI.ERREUR} Cette patrouille est introuvable.`);
  if (!hasRole(interaction.member, config.roles.direction)) {
    return reply(interaction, `${EMOJI.INTERDIT} Seuls les agents de la patrouille et la direction peuvent la gérer.`);
  }
  if (!patrol.managers.includes(interaction.user.id)) {
    patrol.managers.push(interaction.user.id);
    track(patrol, interaction, 'a confirmé vouloir gérer cette patrouille (direction)');
    try {
      await patrol.save();
    } catch (error) {
      if (error.name !== 'VersionError') throw error;
      return reply(interaction, VERSION_ERROR);
    }
    logAction('Patrouille', `${patrol.name} : ${who(interaction)} (direction) peut maintenant la gérer`);
    const own = await findOwnOpenPatrol(patrol, interaction.user.id);
    logChange(
      interaction,
      `a pris la gestion de la patrouille **${patrol.name}** (direction)`,
      [own ? `> **Patrouille en cours de ce membre :** **${own.name}**` : null, patrolLink(patrol)].filter(Boolean),
    );
  }
  const handler = GRANT_ACTIONS[action];
  if (handler) return handler(interaction, [id]);
  return interaction.update(textMessage(`${EMOJI.SUCCES} Tu peux maintenant gérer la patrouille **${patrol.name}**.`));
}

/** « Non » : l'action est ignorée. */
const handleGrantAbort = (interaction) => interaction.update(textMessage(`${EMOJI.RETOUR} Action ignorée.`));

/* ------------------------------------------------------------------ */
/* 👁️ Détails                                                          */
/* ------------------------------------------------------------------ */

const STATUS_LABELS = { in_progress: 'En cours', done: 'Terminée', cancelled: 'Annulée' };
const MAX_DETAILS_CHARS = 3500;

/** Historique de la patrouille : qui a fait quoi, et quand (les plus anciennes actions sont retirées si c'est trop long). */
function renderDetails(patrol) {
  const entries = [...patrol.history];
  // Patrouilles d'avant l'historique : au moins qui l'a lancée.
  if (!entries.some((entry) => entry.text === 'a lancé la patrouille')) {
    entries.unshift({ at: patrol.startedAt, userId: patrol.creatorId, text: 'a lancé la patrouille' });
  }
  const lines = entries.map((entry) => `> \`${formatClock(entry.at)}\` <@${entry.userId}> ${entry.text}`);
  let hidden = 0;
  while (lines.join('\n').length > MAX_DETAILS_CHARS && lines.length > 2) {
    lines.splice(1, 1);
    hidden += 1;
  }
  if (hidden) lines.splice(1, 0, `> -# … ${hidden} action(s) plus ancienne(s) non affichée(s)`);
  return [
    `## ${EMOJI.BOUTON_DETAILS_PATROUILLE} Détails de la patrouille ${patrol.name}`,
    `-# ${STATUS_LABELS[patrol.status]} • lancée le <t:${toUnix(patrol.startedAt)}:f>`,
    ...lines,
  ].join('\n');
}

/** 👁️ : détails de tout ce qui a été fait sur la patrouille (message visible seulement par celui qui clique). */
async function handleDetailsButton(interaction, [id]) {
  const patrol = await findPatrol(id);
  if (!patrol) return reply(interaction, `${EMOJI.ERREUR} Cette patrouille est introuvable.`);
  return interaction.reply(ephemeralText(renderDetails(patrol)));
}

/* ------------------------------------------------------------------ */
/* Fil « toujours en cours ? » (aucune action depuis un moment)        */
/* ------------------------------------------------------------------ */

/** Réponse possible seulement par les agents de la patrouille et la direction, tant qu'elle est en cours. */
async function loadInactivityPatrol(interaction, id) {
  const patrol = await findPatrol(id);
  if (!patrol || patrol.status !== 'in_progress') {
    await interaction.update(textMessage(`${EMOJI.INFO} Cette patrouille n'est plus en cours.`));
    return null;
  }
  if (!isMember(patrol, interaction.user.id) && !hasRole(interaction.member, config.roles.direction)) {
    await reply(interaction, `${EMOJI.INTERDIT} Seuls les agents de la patrouille et la direction peuvent répondre.`);
    return null;
  }
  return patrol;
}

/** Fil « toujours en cours ? » de la réponse : celui du bouton, à défaut celui enregistré sur la patrouille. */
const answerThreadId = (interaction, patrol) => (interaction.channel?.isThread?.() ? interaction.channel.id : patrol.inactivityThreadId);

/**
 * Supprime le fil « toujours en cours ? » de la patrouille (s'il y en a un).
 * @returns {Promise<boolean>} false si Discord l'a refusé (permission « Gérer les fils » du bot).
 */
async function deleteInactivityThread(interaction, patrol, threadId) {
  if (!threadId) return true;
  const thread =
    interaction.channel?.id === threadId ? interaction.channel : await interaction.client.channels.fetch(threadId).catch(() => null);
  if (!thread) return true;
  try {
    await thread.delete(`Patrouille ${patrol.name} : réponse à « toujours en cours ? »`);
    return true;
  } catch (error) {
    if (error.code === 10003) return true; // déjà supprimé
    console.error(`[Patrouille] Suppression du fil « toujours en cours ? » de ${patrol.name} impossible :`, error);
    return false;
  }
}

const THREAD_NOT_DELETED = `${EMOJI.ATTENTION} Le fil n'a pas pu être supprimé (permission « Gérer les fils » du bot ?).`;

/** « Oui, toujours en cours » : compte comme une action (nouvelle demande après la même durée sans action), le fil est supprimé. */
async function handleAliveButton(interaction, [id]) {
  const patrol = await loadInactivityPatrol(interaction, id);
  if (!patrol) return;
  track(patrol, interaction, 'a confirmé que la patrouille est toujours en cours');
  const threadId = answerThreadId(interaction, patrol);
  patrol.inactivityThreadId = null;
  try {
    await patrol.save();
  } catch (error) {
    if (error.name !== 'VersionError') throw error;
    return reply(interaction, VERSION_ERROR);
  }
  logAction('Patrouille', `${patrol.name} : ${who(interaction)} confirme qu'elle est toujours en cours`);
  await interaction.deferUpdate();
  if (await deleteInactivityThread(interaction, patrol, threadId)) return;
  return interaction.editReply(
    textMessage(
      `${EMOJI.SUCCES} <@${interaction.user.id}> a confirmé que la patrouille **${patrol.name}** est toujours en cours (\`${formatClock(new Date())}\`).\n${THREAD_NOT_DELETED}`,
    ),
  );
}

const DEAD_IN_PLACE = `${EMOJI.ERREUR} La patrouille est encore sur un lieu : quitte-le d'abord (bouton « Quitter le lieu » sur son message, avec l'heure de départ), puis réponds à nouveau.`;

/** Confirmation Oui / Non de « Non, elle est finie » (`intro` : ligne affichée au-dessus). */
function deadConfirmMessage(patrol, intro = null) {
  const outcome = patrol.visits.length
    ? `Elle sera terminée à l'heure actuelle et ce fil sera supprimé.`
    : `Aucune entreprise n'est renseignée : elle sera annulée (son message supprimé) et ce fil sera supprimé.`;
  return confirmMessage(
    [intro, `## ${EMOJI.ATTENTION} La patrouille ${patrol.name} n'est plus en cours ?\nEs-tu sûr ? ${outcome}`].filter(Boolean).join('\n'),
    `patrouille:deadyes:${patrol._id}`,
    'patrouille:deadno',
  );
}

/**
 * « Non, elle est finie » : confirmation Oui / Non (visible seulement par soi). Lieu en cours : modal « Quitter
 * le lieu » d'abord, la confirmation est affichée une fois le départ enregistré.
 */
async function handleDeadButton(interaction, [id]) {
  const patrol = await loadInactivityPatrol(interaction, id);
  if (!patrol) return;
  const visit = currentVisit(patrol);
  if (visit) {
    return interaction.showModal(buildLeaveModal({ customId: `patrouille:leavesub:${id}:dead`, placeName: visit.name, departure: formatClock(new Date()) }));
  }
  return interaction.reply(ephemeral(deadConfirmMessage(patrol)));
}

/** « Oui » : patrouille terminée (annulée si aucune entreprise), puis fil supprimé. */
async function handleDeadConfirm(interaction, [id]) {
  const patrol = await loadInactivityPatrol(interaction, id);
  if (!patrol) return;
  if (currentVisit(patrol)) return interaction.update(textMessage(DEAD_IN_PLACE));
  const cancelled = !patrol.visits.length;
  patrol.status = cancelled ? 'cancelled' : 'done';
  patrol.endedAt = new Date();
  const threadId = answerThreadId(interaction, patrol);
  patrol.inactivityThreadId = null;
  track(patrol, interaction, cancelled ? "a annulé la patrouille (n'est plus en cours)" : "a terminé la patrouille (n'est plus en cours)");
  try {
    await patrol.save();
  } catch (error) {
    if (error.name !== 'VersionError') throw error;
    return interaction.update(textMessage(VERSION_ERROR));
  }
  let done;
  if (cancelled) {
    await removeCancelledPatrol(interaction, patrol);
    done = `${EMOJI.SUPPRESSION} Patrouille **${patrol.name}** annulée : son message a été supprimé.`;
  } else {
    await archivePatrol(patrol);
    await refreshPatrolMessage(interaction, patrol);
    logAction('Patrouille', `${patrol.name} : ${who(interaction)} a terminé la patrouille (n'est plus en cours)`);
    done = `${EMOJI.SUCCES} Patrouille **${patrol.name}** terminée à \`${formatClock(patrol.endedAt)}\`.`;
  }
  await interaction.update(textMessage(done));
  if (!(await deleteInactivityThread(interaction, patrol, threadId))) await interaction.editReply(textMessage(`${done}\n${THREAD_NOT_DELETED}`)).catch(() => null);
}

/** « Non » : rien ne change. */
const handleDeadAbort = (interaction) => interaction.update(textMessage(`${EMOJI.RETOUR} La patrouille n'est pas fermée.`));

/** Actions refaites après la confirmation de la direction. */
const GRANT_ACTIONS = {
  add: handleAddPlaceButton,
  edit: handleEditPlaceButton,
  leave: handleLeavePlaceButton,
  fix: handleFixButton,
  cancel: handleCancelButton,
  end: handleEndButton,
  reopen: (interaction, [id]) => reopenPatrol(interaction, id),
};

module.exports = {
  handlePickAgent,
  handleFixReasonButton,
  handleFixReasonModal,
  handleAliveButton,
  handleDeadButton,
  handleDeadConfirm,
  handleDeadAbort,
  handlePatrolModal,
  handleAddPlaceButton,
  handleAddPlaceModal,
  handleEditPlaceButton,
  handleEditPlaceModal,
  handleLeavePlaceButton,
  handleLeavePlaceModal,
  handleReasonButton,
  handleReasonModal,
  handleFixButton,
  handleFixPick,
  handleFixModal,
  handleCancelButton,
  handleCancelConfirm,
  handleCancelAbort,
  handleEndButton,
  handleEndConfirm,
  handleEndAbort,
  handleGrantConfirm,
  handleGrantAbort,
  handleDetailsButton,
  reopenPatrol,
};
