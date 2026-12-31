const { model } = require('mongoose');
const Patrol = require('./Patrol');

/** Patrouilles terminées : elles sont déplacées ici depuis Patrouille-EnCours (les annulées sont supprimées). */
const patrolDoneSchema = Patrol.schema.clone();

module.exports = model('Patrouille-Terminee', patrolDoneSchema, 'Patrouille-Terminee');
