const { Schema, model } = require('mongoose');

/** Passage sur un lieu de patrouille (entreprise). */
const visitSchema = new Schema(
  {
    /** Lieu (/gestion → Lieux de patrouille) ; son nom et son émoji sont gardés tels qu'au moment du passage. */
    placeId: { type: Schema.Types.ObjectId, default: null },
    name: { type: String, required: true },
    emoji: { type: String, default: null },
    arrivedAt: { type: Date, required: true },
    /** null tant que la patrouille est sur le lieu. */
    leftAt: { type: Date, default: null },
    /** Raison du dépassement des 30 minutes réglementaires sur le lieu. */
    reason: { type: String, default: null },
  },
  { _id: false },
);

/** Patrouilles (/patrouille) : message dans BOBCAT_PDS_PATROUILLE_CHANNEL_ID, lieux visités. */
const patrolSchema = new Schema(
  {
    guildId: { type: String, required: true, index: true },
    channelId: { type: String, default: null },
    messageId: { type: String, default: null },
    /** Nom de la patrouille (MIKE à ZULU). */
    name: { type: String, required: true },
    /** Membre qui a lancé /patrouille (il fait partie des agents présents). */
    creatorId: { type: String, required: true },
    /** Agents choisis dans le modal (sans le créateur). */
    agents: [{ type: String }],
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    status: { type: String, enum: ['in_progress', 'done', 'cancelled'], default: 'in_progress' },
    visits: [visitSchema],
  },
  // Deux agents qui modifient la patrouille en même temps : la seconde modification est refusée.
  { timestamps: true, optimisticConcurrency: true },
);

module.exports = model('Patrouille', patrolSchema, 'Patrouille');
