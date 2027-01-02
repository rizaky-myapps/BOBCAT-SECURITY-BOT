const { Schema, model } = require('mongoose');

/** Salons et fils dans lesquels le bot doit envoyer un message tous les dimanches à 23:59:59 (/gestion → Séparateurs). */
const separatorChannelSchema = new Schema(
  {
    guildId: { type: String, required: true },
    channelId: { type: String, required: true },
    /** « salon » ou « fil » (null pour les salons ajoutés avant : déduit du salon Discord). */
    kind: { type: String, enum: ['salon', 'fil', null], default: null },
    /** Dernier séparateur envoyé par le bot dans ce salon (null si aucun). */
    lastMessageId: { type: String, default: null },
    lastSentAt: { type: Date, default: null },
    /** Séparateurs envoyés par « Tester les séparateurs », pas encore supprimés. */
    testMessageIds: [{ type: String }],
  },
  { timestamps: true },
);

separatorChannelSchema.index({ guildId: 1, channelId: 1 }, { unique: true });

module.exports = model('Separateur-Salons', separatorChannelSchema, 'Separateur-Salons');
