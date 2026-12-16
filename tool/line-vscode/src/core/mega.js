'use strict';

/*
 * Mega stones: what a mon has to hold for `<move> mega` to do anything. The stones are the ones in the game (data/rom/rom_items.tsv,
 * HOLD_EFFECT_MEGA_STONE; a test compares the two). Charizard and Mewtwo have two.
 */

const { toId } = require('./lines');

const STONES = {
  Venusaur: ['Venusaurite'], Charizard: ['Charizardite X', 'Charizardite Y'], Blastoise: ['Blastoisinite'], Beedrill: ['Beedrillite'],
  Pidgeot: ['Pidgeotite'], Alakazam: ['Alakazite'], Slowbro: ['Slowbronite'], Gengar: ['Gengarite'], Kangaskhan: ['Kangaskhanite'],
  Pinsir: ['Pinsirite'], Gyarados: ['Gyaradosite'], Aerodactyl: ['Aerodactylite'], Mewtwo: ['Mewtwonite X', 'Mewtwonite Y'],
  Ampharos: ['Ampharosite'], Steelix: ['Steelixite'], Scizor: ['Scizorite'], Heracross: ['Heracronite'], Houndoom: ['Houndoominite'],
  Tyranitar: ['Tyranitarite'], Sceptile: ['Sceptilite'], Blaziken: ['Blazikenite'], Swampert: ['Swampertite'], Gardevoir: ['Gardevoirite'],
  Sableye: ['Sablenite'], Mawile: ['Mawilite'], Aggron: ['Aggronite'], Medicham: ['Medichamite'], Manectric: ['Manectite'],
  Sharpedo: ['Sharpedonite'], Camerupt: ['Cameruptite'], Altaria: ['Altarianite'], Banette: ['Banettite'], Absol: ['Absolite'],
  Glalie: ['Glalitite'], Salamence: ['Salamencite'], Metagross: ['Metagrossite'], Latias: ['Latiasite'], Latios: ['Latiosite'],
  Lopunny: ['Lopunnite'], Garchomp: ['Garchompite'], Lucario: ['Lucarionite'], Abomasnow: ['Abomasite'], Gallade: ['Galladite'],
  Audino: ['Audinite'], Diancie: ['Diancite']
};
const byId = new Map(Object.entries(STONES).map(([species, stones]) => [toId(species), stones]));

/** "Ampharos-Mega" -> "Ampharos" (a box export can list the mega form too). */
const baseSpecies = name => String(name).replace(/-Mega(-[XY])?$/i, '');

/** The mega stones of a species, [] when it has none. A regional form has none (Slowbro-Galar). */
const megaStonesOf = species => byId.get(toId(baseSpecies(species))) || [];

module.exports = { STONES, baseSpecies, megaStonesOf };
