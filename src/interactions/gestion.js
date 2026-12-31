const { isValidObjectId } = require('mongoose');
const Vehicle = require('../models/Vehicle');
const PatrolPlace = require('../models/PatrolPlace');
const SeparatorChannel = require('../models/SeparatorChannel');
const SeparatorText = require('../models/SeparatorText');
const vehicles = require('../gestion/vehicles');
const places = require('../gestion/places');
const separators = require('../gestion/separators');
const Supervisor = require('../models/Supervisor');
const supervisors = require('../gestion/supervisors');
const { config } = require('../config');
const { ephemeralPanel, getDeleteSelection, normalizeSpaces } = require('../gestion/ui');
const { ephemeralText } = require('../utils/v2');
const { logAction, who } = require('../utils/logger');
const EMOJI = require('../emoji');

/** Erreur MongoDB « clé en double » (index unique). */
const isDuplicate = (error) => error?.code === 11000;

/* ------------------------------------------------------------------ */
/* Menu de /gestion : chaque partie ouvre son panneau (éphémère)       */
/* ------------------------------------------------------------------ */

const PANELS = {
  lieux: (interaction) => places.renderPlacePanel(interaction.guildId),
  sup: (interaction) => supervisors.renderSupervisorPanel(interaction.guild),
  vehicules: (interaction) => vehicles.renderVehiclePanel(interaction.guildId),
  sep: (interaction) => separators.renderSeparatorPanel(interaction.guild),
};

/** Choix dans le menu de gestion : la partie s'ouvre sous le menu, dans le même message (et sort de la liste). */
async function handleGestionMenu(interaction) {
  const render = PANELS[interaction.values[0]];
  if (!render) return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Choix inconnu.`));
  return interaction.update(await render(interaction));
}

/* ------------------------------------------------------------------ */
/* Véhicules                                                           */
/* ------------------------------------------------------------------ */

const updateVehiclePanel = async (interaction, options) =>
  interaction.update(await vehicles.renderVehiclePanel(interaction.guildId, options));

const handleVehiclePage = (interaction, [page]) => updateVehiclePanel(interaction, { page: Number(page) });

async function handleVehicleAddButton(interaction, [page]) {
  const names = vehicles.groupVehicles(await Vehicle.find({ guildId: interaction.guildId })).map((group) => group.name);
  return interaction.showModal(vehicles.buildAddModal(page, names));
}

async function handleVehicleAddModal(interaction, [page]) {
  const { fields } = interaction;
  const [nameChoice] = fields.getStringSelectValues(vehicles.FIELDS.name);
  const isOther = nameChoice === vehicles.NAME_OTHER;
  const rawName = isOther ? normalizeSpaces(fields.getTextInputValue(vehicles.FIELDS.otherName)) : normalizeSpaces(nameChoice);
  const plate = vehicles.normalizePlate(fields.getTextInputValue(vehicles.FIELDS.plate));
  const km = vehicles.parseKm(fields.getTextInputValue(vehicles.FIELDS.km));
  const [tag = null] = fields.fields.get(vehicles.FIELDS.tag)?.values ?? [];

  if (!rawName) {
    return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Tu as choisi « Autre » : écris le nom du véhicule dans le champ prévu.`));
  }
  const plateError = vehicles.getPlateError(plate);
  if (plateError) return interaction.reply(ephemeralText(plateError));
  if (km === null) return interaction.reply(ephemeralText(vehicles.KM_ERROR));
  if (tag && !vehicles.TAGS.some((item) => item.value === tag)) return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Tag invalide.`));

  // Même nom qu'un véhicule existant (majuscules / accents près) : regroupé sous le nom existant.
  const existing = await Vehicle.find({ guildId: interaction.guildId });
  const name = existing.find((vehicle) => vehicles.sameName(vehicle.name, rawName))?.name ?? rawName;

  try {
    await Vehicle.create({ guildId: interaction.guildId, name, plate, nextServiceKm: km, tag });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    return interaction.reply(ephemeralText(`${EMOJI.ERREUR} La plaque \`${plate}\` est déjà enregistrée.`));
  }
  logAction('BDD', `Création dans Vehicule-List : ${name} ${plate} (prochain entretien ${km} km${tag ? `, tag ${tag}` : ''}) par ${who(interaction)}`);
  return updateVehiclePanel(interaction, { page: Number(page), focus: name });
}

/** Véhicule de ce serveur, ou null. */
async function findVehicle(interaction, id) {
  return isValidObjectId(id) ? Vehicle.findOne({ _id: id, guildId: interaction.guildId }) : null;
}

async function handleVehicleEditButton(interaction, [vehicleId, page]) {
  const vehicle = await findVehicle(interaction, vehicleId);
  if (!vehicle) {
    await updateVehiclePanel(interaction, { page: Number(page) });
    return interaction.followUp(ephemeralText(`${EMOJI.ERREUR} Ce véhicule n'existe plus : la liste a été mise à jour.`));
  }
  const all = await Vehicle.find({ guildId: interaction.guildId });
  const group = vehicles.groupVehicles(all).find((item) => vehicles.sameName(item.name, vehicle.name));
  return interaction.showModal(vehicles.buildEditModal(group, vehicleId, page));
}

async function handleVehicleEditModal(interaction, [, page]) {
  const selection = vehicles.getEditSelection(interaction);
  if (selection.length !== 1) return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Choisis une seule plaque.`));
  const [selectedId] = selection;
  const km = vehicles.parseKm(interaction.fields.getTextInputValue(vehicles.FIELDS.km));
  if (km === null) return interaction.reply(ephemeralText(vehicles.KM_ERROR));

  const vehicle = isValidObjectId(selectedId)
    ? await Vehicle.findOneAndUpdate(
        { _id: selectedId, guildId: interaction.guildId },
        { $set: { nextServiceKm: km } },
        { returnDocument: 'after' },
      )
    : null;
  if (!vehicle) return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Ce véhicule n'existe plus.`));
  logAction('BDD', `Modification dans Vehicule-List : ${vehicle.name} ${vehicle.plate} → prochain entretien ${km} km par ${who(interaction)}`);
  return updateVehiclePanel(interaction, { page: Number(page) });
}

async function handleVehicleDeleteButton(interaction, [page]) {
  const all = await Vehicle.find({ guildId: interaction.guildId });
  if (!all.length) return updateVehiclePanel(interaction, { page: Number(page) });
  return interaction.showModal(vehicles.buildDeleteVehicleModal(all, page));
}

async function handleVehicleDeleteModal(interaction, [page]) {
  const ids = getDeleteSelection(interaction).filter(isValidObjectId);
  if (ids.length) {
    const deleted = await Vehicle.find({ _id: { $in: ids }, guildId: interaction.guildId });
    await Vehicle.deleteMany({ _id: { $in: ids }, guildId: interaction.guildId });
    if (deleted.length) {
      logAction('BDD', `Suppression dans Vehicule-List : ${deleted.map((v) => `${v.name} ${v.plate}`).join(', ')} par ${who(interaction)}`);
    }
  }
  return updateVehiclePanel(interaction, { page: Number(page) });
}

/* ------------------------------------------------------------------ */
/* Lieux de patrouille                                                 */
/* ------------------------------------------------------------------ */

const updatePlacePanel = async (interaction) => interaction.update(await places.renderPlacePanel(interaction.guildId));

const handlePlaceAddButton = (interaction) => interaction.showModal(places.buildAddPlaceModal());

async function handlePlaceAddModal(interaction) {
  const { values, error } = places.readPlaceFields(interaction.fields);
  if (error) return interaction.reply(ephemeralText(`${error}\nLe lieu n'a pas été ajouté.`));
  try {
    await PatrolPlace.create({ guildId: interaction.guildId, ...values });
  } catch (createError) {
    if (!isDuplicate(createError)) throw createError;
    return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Le lieu « ${values.name} » est déjà enregistré.`));
  }
  logAction('BDD', `Création dans Lieu-Patrouille-List : ${values.emoji} ${values.name} (${values.when}, ${values.weeklyMaxMinutes} min / semaine, ${values.visitMaxMinutes ?? 'pas de limite'} par passage) par ${who(interaction)}`);
  return updatePlacePanel(interaction);
}

/**
 * Bouton ✏️ d'une catégorie : nouveau message avec la liste des entreprises de cette catégorie.
 * Le panneau est retenu pour être mis à jour après une modification.
 */
async function handlePlacePen(interaction, [categoryValue]) {
  await interaction.deferUpdate();
  const key = places.rememberPanel(interaction);
  return interaction.followUp(ephemeralPanel(await places.renderPenMessage(interaction.guildId, categoryValue, key)));
}

/** Met à jour le message ✏️ (avec un message) et le panneau « Lieux de patrouille ». */
async function updatePenMessage(interaction, categoryValue, key, notice) {
  await interaction.update(await places.renderPenMessage(interaction.guildId, categoryValue, key, notice));
  await places.refreshPanel(key, interaction.guildId);
}

/** Entreprise choisie dans la liste du message ✏️ : modal de modification. */
async function handlePlacePick(interaction, [categoryValue, key]) {
  const [placeId] = interaction.values;
  const place = isValidObjectId(placeId) ? await PatrolPlace.findOne({ _id: placeId, guildId: interaction.guildId }) : null;
  if (!place) return updatePenMessage(interaction, categoryValue, key, `${EMOJI.ERREUR} Ce lieu n'existe plus : la liste a été mise à jour.`);
  return interaction.showModal(places.buildEditPlaceModal(place, categoryValue, key));
}

async function handlePlaceEditModal(interaction, [placeId, categoryValue, key]) {
  const { values, error } = places.readPlaceFields(interaction.fields);
  if (error) return interaction.reply(ephemeralText(`${error}\nLe lieu n'a pas été modifié.`));
  const duplicateMessage = `${EMOJI.ERREUR} Un autre lieu s'appelle déjà « ${values.name} ». Le lieu n'a pas été modifié.`;
  const sameName = await PatrolPlace.findOne({ guildId: interaction.guildId, nameKey: values.nameKey });
  if (sameName && String(sameName._id) !== placeId) {
    return interaction.reply(ephemeralText(duplicateMessage));
  }
  let place;
  try {
    place = isValidObjectId(placeId)
      ? await PatrolPlace.findOneAndUpdate({ _id: placeId, guildId: interaction.guildId }, { $set: values }, { returnDocument: 'after' })
      : null;
  } catch (updateError) {
    if (!isDuplicate(updateError)) throw updateError;
    return interaction.reply(ephemeralText(duplicateMessage));
  }
  if (!place) return updatePenMessage(interaction, categoryValue, key, `${EMOJI.ERREUR} Ce lieu n'existe plus : la liste a été mise à jour.`);
  logAction('BDD', `Modification dans Lieu-Patrouille-List : ${place.emoji} ${place.name} (${place.when}, ${place.weeklyMaxMinutes} min / semaine, ${place.visitMaxMinutes ?? 'pas de limite'} par passage) par ${who(interaction)}`);
  return updatePenMessage(interaction, categoryValue, key, `${EMOJI.SUCCES} « ${place.name} » modifié.`);
}

/** « Supprimer » du message ✏️ : lieux de la catégorie à cocher. */
async function handlePlacePenDelete(interaction, [categoryValue, key]) {
  const inCategory = (await PatrolPlace.find({ guildId: interaction.guildId })).filter(
    (place) => places.categoryOf(place).value === categoryValue,
  );
  if (!inCategory.length) return updatePenMessage(interaction, categoryValue, key);
  return interaction.showModal(places.buildDeletePlaceModal(inCategory, categoryValue, key));
}

async function handlePlacePenDeleteModal(interaction, [categoryValue, key]) {
  const ids = getDeleteSelection(interaction).filter(isValidObjectId);
  let notice;
  if (ids.length) {
    const deleted = await PatrolPlace.find({ _id: { $in: ids }, guildId: interaction.guildId });
    await PatrolPlace.deleteMany({ _id: { $in: ids }, guildId: interaction.guildId });
    if (deleted.length) {
      logAction('BDD', `Suppression dans Lieu-Patrouille-List : ${deleted.map((p) => p.name).join(', ')} par ${who(interaction)}`);
      notice = `${EMOJI.SUCCES} Supprimé(s) : ${deleted.map((p) => `« ${p.name} »`).join(', ')}.`;
    }
  }
  return updatePenMessage(interaction, categoryValue, key, notice);
}

/* ------------------------------------------------------------------ */
/* Séparateurs                                                         */
/* ------------------------------------------------------------------ */

const updateSeparatorPanel = async (interaction) => interaction.update(await separators.renderSeparatorPanel(interaction.guild));

const handleSeparatorAddButton = (interaction) => interaction.showModal(separators.buildAddSeparatorModal());

async function handleSeparatorAddModal(interaction) {
  const ids = interaction.fields.fields.get(separators.CHANNELS_FIELD)?.values ?? [];
  if (ids.length) {
    await SeparatorChannel.bulkWrite(
      ids.map((channelId) => ({
        updateOne: {
          filter: { guildId: interaction.guildId, channelId },
          update: { $setOnInsert: { guildId: interaction.guildId, channelId } },
          upsert: true,
        },
      })),
    );
    logAction('BDD', `Ajout dans Separateur-List : ${ids.join(', ')} par ${who(interaction)}`);
  }
  return updateSeparatorPanel(interaction);
}

async function handleSeparatorDeleteButton(interaction) {
  const channels = await separators.getSeparatorChannels(interaction.guild);
  if (!channels.length) return updateSeparatorPanel(interaction);
  return interaction.showModal(separators.buildDeleteSeparatorModal(channels));
}

async function handleSeparatorDeleteModal(interaction) {
  const ids = getDeleteSelection(interaction);
  if (ids.length) {
    const { deletedCount } = await SeparatorChannel.deleteMany({ guildId: interaction.guildId, channelId: { $in: ids } });
    if (deletedCount) logAction('BDD', `Suppression dans Separateur-List : ${ids.join(', ')} par ${who(interaction)}`);
  }
  return updateSeparatorPanel(interaction);
}

async function handleSeparatorTextButton(interaction) {
  return interaction.showModal(separators.buildSeparatorTextModal(await separators.getSeparatorText(interaction.guildId)));
}

async function handleSeparatorTextModal(interaction) {
  const value = interaction.fields.getTextInputValue(separators.TEXT_FIELD).trim();
  if (!value) return interaction.reply(ephemeralText(`${EMOJI.ERREUR} Le texte ne peut pas être vide.`));
  await SeparatorText.findOneAndUpdate({ guildId: interaction.guildId }, { $set: { text: value } }, { upsert: true });
  logAction('BDD', `Texte des séparateurs modifié par ${who(interaction)} (${value.length} caractères)`);
  return updateSeparatorPanel(interaction);
}

/* ------------------------------------------------------------------ */
/* Superviseurs ATM                                                    */
/* ------------------------------------------------------------------ */

const updateSupervisorPanel = async (interaction) => interaction.update(await supervisors.renderSupervisorPanel(interaction.guild));

/** Rôle CO ATM (obligatoire pour être superviseur), ou null après avoir répondu à l'utilisateur. */
async function getCoAtmRole(interaction) {
  const roleId = config.roles.coAtm;
  if (!roleId) {
    await interaction.reply(ephemeralText(`${EMOJI.ERREUR} Le rôle CO ATM n'est pas configuré (\`BOBCAT_CO_ATM_ROLE_ID\` dans le .env).`));
    return null;
  }
  const role = interaction.guild.roles.cache.get(roleId);
  if (!role) await interaction.reply(ephemeralText(`${EMOJI.ERREUR} Le rôle CO ATM configuré est introuvable sur ce serveur.`));
  return role ?? null;
}

/** « Ajouter un superviseur » : seuls les membres ayant le rôle CO ATM sont proposés. */
async function handleSupervisorAddButton(interaction) {
  const role = await getCoAtmRole(interaction);
  if (!role) return;
  const candidates = await supervisors.getSupervisorCandidates(interaction.guild, role);
  if (!candidates.length) {
    const hasMembers = role.members.some((member) => !member.user.bot);
    return interaction.reply(
      ephemeralText(
        hasMembers
          ? `${EMOJI.INFO} Tous les membres ayant le rôle « ${role.name} » sont déjà superviseurs.`
          : `${EMOJI.ERREUR} Aucun membre n'a le rôle « ${role.name} ».`,
      ),
    );
  }
  return interaction.showModal(supervisors.buildAddSupervisorModal(candidates, role.name));
}

/** Membres choisis : ajoutés s'ils ont toujours le rôle CO ATM ; les autres sont signalés sous le panneau. */
async function handleSupervisorAddModal(interaction) {
  const role = await getCoAtmRole(interaction);
  if (!role) return;
  const { guild, guildId } = interaction;
  const ids = supervisors.getAddSelection(interaction);
  const members = await Promise.all(ids.map(async (userId) => guild.members.cache.get(userId) ?? guild.members.fetch?.(userId).catch(() => null)));
  const added = members.filter((member) => member && !member.user.bot && member.roles.cache.has(role.id));
  const refused = ids.filter((userId) => !added.some((member) => member.id === userId));
  if (added.length) {
    await Supervisor.bulkWrite(
      added.map((member) => ({
        updateOne: {
          filter: { guildId, userId: member.id },
          update: { $set: { name: member.displayName, roleLostAt: null } },
          upsert: true,
        },
      })),
    );
    logAction('BDD', `Ajout dans Superviseur-List : ${added.map((m) => `${m.displayName} (${m.id})`).join(', ')} par ${who(interaction)}`);
  }
  await updateSupervisorPanel(interaction);
  if (refused.length) {
    return interaction.followUp(
      ephemeralText(`${EMOJI.ERREUR} Pas ajouté(s), faute du rôle « ${role.name} » : ${refused.map((userId) => `<@${userId}>`).join(', ')}.`),
    );
  }
}

async function handleSupervisorDeleteButton(interaction) {
  const list = await supervisors.getSupervisors(interaction.guild);
  if (!list.length) return updateSupervisorPanel(interaction);
  return interaction.showModal(supervisors.buildDeleteSupervisorModal(list));
}

async function handleSupervisorDeleteModal(interaction) {
  const ids = getDeleteSelection(interaction);
  if (ids.length) {
    const { deletedCount } = await Supervisor.deleteMany({ guildId: interaction.guildId, userId: { $in: ids } });
    if (deletedCount) logAction('BDD', `Suppression dans Superviseur-List : ${ids.join(', ')} par ${who(interaction)}`);
  }
  return updateSupervisorPanel(interaction);
}

module.exports = {
  handleSupervisorAddButton,
  handleSupervisorAddModal,
  handleSupervisorDeleteButton,
  handleSupervisorDeleteModal,
  handleGestionMenu,
  handleVehiclePage,
  handleVehicleAddButton,
  handleVehicleAddModal,
  handleVehicleEditButton,
  handleVehicleEditModal,
  handleVehicleDeleteButton,
  handleVehicleDeleteModal,
  handlePlaceAddButton,
  handlePlaceAddModal,
  handlePlacePen,
  handlePlacePick,
  handlePlaceEditModal,
  handlePlacePenDelete,
  handlePlacePenDeleteModal,
  handleSeparatorAddButton,
  handleSeparatorAddModal,
  handleSeparatorDeleteButton,
  handleSeparatorDeleteModal,
  handleSeparatorTextButton,
  handleSeparatorTextModal,
};
