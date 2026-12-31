const { LabelBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { placeOption } = require('../gestion/places');

/** Listes d'entreprises (25 par liste) : 2 listes s'il y en a plus de 25. */
const PLACE_FIELDS = ['lieu_1', 'lieu_2'];
const ARRIVAL_FIELD = 'arrivee';
const DEPARTURE_FIELD = 'depart';
const REASON_FIELD = 'raison';
/** Temps réglementaire sur un même lieu, en minutes. */
const VISIT_LIMIT_MINUTES = 30;
/** Raison obligatoire seulement au-delà de 35 minutes (marge pour ceux qui ne sont pas précis). */
const REASON_REQUIRED_AFTER_MINUTES = 35;

/**
 * Modal « Ajouter un lieu » / « Modifier le lieu en cours » : une ou deux listes d'entreprises
 * (/gestion → Lieux de patrouille), puis l'heure d'arrivée, déjà remplie.
 * @param {{ customId: string, title: string, places: object[], selectedId?: string|null, arrival: string }} params
 */
function buildPlaceModal({ customId, title, places, selectedId = null, arrival }) {
  const chunks = [];
  for (let i = 0; i < places.length && chunks.length < PLACE_FIELDS.length; i += 25) chunks.push(places.slice(i, i + 25));
  const modal = new ModalBuilder().setCustomId(customId).setTitle(title);
  chunks.forEach((chunk, i) => {
    const label = new LabelBuilder()
      .setLabel(chunks.length > 1 ? `Entreprise (${i + 1}/${chunks.length})` : 'Entreprise')
      .setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId(PLACE_FIELDS[i])
          .setPlaceholder("Sélectionne l'entreprise")
          .setRequired(chunks.length === 1)
          .setMinValues(chunks.length === 1 ? 1 : 0)
          .setMaxValues(1)
          .addOptions(chunk.map((place) => ({ ...placeOption(place), default: String(place._id) === String(selectedId) }))),
      );
    if (i === 0 && chunks.length > 1) label.setDescription("Choisis une seule entreprise, dans l'une des deux listes.");
    modal.addLabelComponents(label);
  });
  return modal.addLabelComponents(
    new LabelBuilder()
      .setLabel("Heure d'arrivée")
      .setTextInputComponent(
        new TextInputBuilder().setCustomId(ARRIVAL_FIELD).setStyle(TextInputStyle.Short).setPlaceholder('19h05').setMaxLength(8).setValue(arrival),
      ),
  );
}

/** Entreprises choisies dans le modal (toutes listes confondues). */
const getPickedPlaces = (interaction) => PLACE_FIELDS.flatMap((id) => interaction.fields.fields.get(id)?.values ?? []);

/** Modal « Quitter le lieu » : heure de départ (déjà remplie) et raison du dépassement des 30 minutes. */
function buildLeaveModal({ customId, placeName, departure }) {
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(`Quitter : ${placeName}`.slice(0, 45))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Heure de départ')
        .setTextInputComponent(
          new TextInputBuilder().setCustomId(DEPARTURE_FIELD).setStyle(TextInputStyle.Short).setPlaceholder('19h35').setMaxLength(8).setValue(departure),
        ),
      new LabelBuilder()
        .setLabel(`Raison du dépassement des ${VISIT_LIMIT_MINUTES} minutes`)
        .setDescription(`À remplir si tu es resté plus de ${VISIT_LIMIT_MINUTES} minutes sur le lieu.`)
        .setTextInputComponent(
          new TextInputBuilder().setCustomId(REASON_FIELD).setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500),
        ),
    );
}

/**
 * Modal « Modifier un lieu terminé » : heures d'arrivée et de départ, raison du dépassement (déjà remplies).
 * @param {{ customId: string, visit: { name: string, reason?: string|null }, arrival: string, departure: string }} params
 */
function buildFixModal({ customId, visit, arrival, departure }) {
  const reason = new TextInputBuilder().setCustomId(REASON_FIELD).setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500);
  if (visit.reason) reason.setValue(visit.reason);
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(`Modifier : ${visit.name}`.slice(0, 45))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel("Heure d'arrivée")
        .setTextInputComponent(new TextInputBuilder().setCustomId(ARRIVAL_FIELD).setStyle(TextInputStyle.Short).setMaxLength(8).setValue(arrival)),
      new LabelBuilder()
        .setLabel('Heure de départ')
        .setTextInputComponent(new TextInputBuilder().setCustomId(DEPARTURE_FIELD).setStyle(TextInputStyle.Short).setMaxLength(8).setValue(departure)),
      new LabelBuilder()
        .setLabel(`Raison du dépassement des ${VISIT_LIMIT_MINUTES} minutes`)
        .setDescription(`À remplir si tu es resté plus de ${VISIT_LIMIT_MINUTES} minutes sur le lieu.`)
        .setTextInputComponent(reason),
    );
}

/** Modal « Indiquer la raison du dépassement » : seulement la raison (le départ a déjà été saisi). */
function buildReasonModal({ customId, placeName, spent }) {
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle('Raison du dépassement')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel(`Raison du dépassement des ${VISIT_LIMIT_MINUTES} minutes`)
        .setDescription(`${spent} sur ${placeName}`.slice(0, 100))
        .setTextInputComponent(new TextInputBuilder().setCustomId(REASON_FIELD).setStyle(TextInputStyle.Paragraph).setMaxLength(500)),
    );
}

module.exports = {
  buildFixModal,
  REASON_REQUIRED_AFTER_MINUTES,
  buildReasonModal,
  ARRIVAL_FIELD,
  DEPARTURE_FIELD,
  REASON_FIELD,
  VISIT_LIMIT_MINUTES,
  buildLeaveModal,
  buildPlaceModal,
  getPickedPlaces,
};
