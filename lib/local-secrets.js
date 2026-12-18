'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const file = path.join(__dirname, '..', '.local-secrets.json');
let values;
try { values = JSON.parse(fs.readFileSync(file, 'utf8')); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  const initial = Object.fromEntries(['admin','family','discipline','teacher','center','exchange','reset','student'].map(k => [k, crypto.randomBytes(18).toString('base64url')]));
  try { fs.writeFileSync(file, JSON.stringify(initial, null, 2), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  values = JSON.parse(fs.readFileSync(file, 'utf8'));
}
module.exports = function secret(key) {
  const value = process.env['JX_' + key.toUpperCase() + '_PASSWORD'] || values[key];
  if (typeof value !== 'string' || value.length < 12) throw new Error('Credential must contain at least 12 characters: ' + key);
  return value;
};
