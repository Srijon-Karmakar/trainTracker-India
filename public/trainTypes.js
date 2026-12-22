// Train categories. The first digit of a number gives most of them away; Vande Bharat and other named
// services share the express series, so those come from the name, or from a generated list when only the
// number is known (Loko's all-trains map has no names).
import { NAMED } from './namedTrains.js';

// pace: a cautious typical speed in km/h, for trains that are under way with no speed reported.
export const TYPES = {
  vande: { label: 'Vande Bharat', colour: '#f26a00', pace: 80 },
  premium: { label: 'Rajdhani, Shatabdi, Duronto, Tejas', short: 'Premium', colour: '#c4122f', pace: 75 },
  express: { label: 'Express and mail', short: 'Express', colour: '#1f5fd0', pace: 55 },
  passenger: { label: 'Passenger, MEMU, DEMU', short: 'Passenger', colour: '#14803c', pace: 40 },
  local: { label: 'Local and suburban', short: 'Local', colour: '#8a35c4', pace: 35 },
  special: { label: 'Special', colour: '#0b7f8c', pace: 45 },
};
export const paceOf = (type, speed, underWay) => (speed > 0 ? speed : underWay ? TYPES[type].pace : 0);
export const typeName = (type) => TYPES[type].short ?? TYPES[type].label;

const listed = new Map(Object.entries(NAMED).flatMap(([type, numbers]) => numbers.split(' ').filter(Boolean).map((n) => [n, type])));
const SERIES = { 0: 'special', 3: 'local', 4: 'local', 5: 'passenger', 6: 'passenger', 7: 'passenger', 9: 'local' };

export const typeByNumber = (number) => (/^\d{5}$/.test(number) ? SERIES[number[0]] : null) ?? 'express';

export function typeByName(number, name) {
  if (/vande bharat/i.test(name)) return 'vande';
  if (/^0\d{4}$/.test(number)) return 'special';
  if (/passenger|\b[md]emu\b|namo bharat|toy train/i.test(name)) return 'passenger';
  if (/rajdhani|(?<!jan )shatabdi|duronto|tejas/i.test(name)) return 'premium';
  if (/\blocal\b|\bemu\b|suburban/i.test(name)) return 'local';
  return typeByNumber(number);
}

export const trainType = (number, name) => (name ? typeByName(number, name) : listed.get(number) ?? typeByNumber(number));
