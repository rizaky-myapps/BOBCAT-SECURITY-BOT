const { Schema, model } = require('mongoose');

/** Statut et activité du bot (/gestion → Statut du bot) : un seul document, appliqué à chaque connexion. */
const botPresenceSchema = new Schema(
  {
    /** online, idle, dnd ou invisible. */
    status: { type: String, enum: ['online', 'idle', 'dnd', 'invisible'], default: 'online' },
    /** Type d'activité (ActivityType de Discord), null si aucune activité. */
    activityType: { type: Number, default: null },
    activityText: { type: String, default: null },
  },
  { timestamps: true },
);

module.exports = model('Bot-Statut', botPresenceSchema, 'Bot-Statut');
