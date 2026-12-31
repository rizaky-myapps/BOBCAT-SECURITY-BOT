const { model } = require('mongoose');
const Patrol = require('./Patrol');

/** Patrouilles terminées ou annulées : elles sont déplacées ici depuis Patrouille-EnCours. */
const patrolDoneSchema = Patrol.schema.clone();

module.exports = model('Patrouille-Terminee', patrolDoneSchema, 'Patrouille-Terminee');
