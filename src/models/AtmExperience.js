const { Schema, model } = require('mongoose');

/**
 * Membres ayant déjà fait une session ATM : ajoutés automatiquement à la fin d'une session (dispatch),
 * ou à la main via /gestion → Expérience ATM. Les autres ont le logo 🆕.
 */
const atmExperienceSchema = new Schema(
  {
    guildId: { type: String, required: true },
    userId: { type: String, required: true },
    /** « session » : après une session terminée ; « manuel » : référencé via /gestion. */
    source: { type: String, enum: ['session', 'manuel'], required: true },
    sessionId: { type: Schema.Types.ObjectId, default: null },
  },
  { timestamps: true },
);

atmExperienceSchema.index({ guildId: 1, userId: 1 }, { unique: true });

module.exports = model('Session-ATM-Experience', atmExperienceSchema, 'Session-ATM-Experience');
