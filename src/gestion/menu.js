const { ActionRowBuilder, ContainerBuilder, StringSelectMenuBuilder } = require('discord.js');
const { ephemeralPanel, panelMessage, text } = require('./ui');
const EMOJI = require('../emoji');

/** Parties de /gestion (chacune ouvre son panneau, visible uniquement par soi). */
const GESTION_OPTIONS = [
  {
    value: 'lieux',
    label: 'Lieu de patrouille',
    description: "Gérer les entreprise, le temps max par passage, le nombres d'heures max par semaine, ...",
    emoji: EMOJI.MENU_GESTION_LIEUX,
  },
  {
    value: 'sup',
    label: 'Liste des superviseurs',
    description: 'Ajouter / Supprimer un ou plusieurs superviseur ATM',
    emoji: EMOJI.MENU_GESTION_SUPERVISEURS,
  },
  {
    value: 'vehicules',
    label: 'Liste des véhicules',
    description: "Véhicules de l'entreprise avec le nombres de km du prochain entretien et disponibilité pour les ATM",
    emoji: EMOJI.MENU_GESTION_VEHICULES,
  },
  {
    value: 'sep',
    label: 'Séparateur de semaine',
    description: 'Ajouter / Supprimer des séparateur de semaine dans 1 ou plusieurs salons',
    emoji: EMOJI.MENU_GESTION_SEPARATEURS,
  },
];

/** Menu de gestion (remis à zéro après chaque choix, pour pouvoir rechoisir la même partie). */
function buildGestionMenu() {
  const select = new StringSelectMenuBuilder().setCustomId('ges:menu').setMinValues(1).setMaxValues(1).addOptions(GESTION_OPTIONS);
  const container = new ContainerBuilder()
    .addTextDisplayComponents(text('# MENU DE GESTION\n- Que souhaitez vous gerer ?'))
    .addActionRowComponents(new ActionRowBuilder().addComponents(select));
  return panelMessage(container);
}

/** Réponse à /gestion (visible uniquement par soi). */
const renderGestionMenu = () => ephemeralPanel(buildGestionMenu());

module.exports = { GESTION_OPTIONS, buildGestionMenu, renderGestionMenu };
