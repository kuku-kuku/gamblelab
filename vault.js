// vault.js
const balance = require("./balance");

// Paprastas "vault" wrapperis.
// Jei vėliau norėsi: čia galėsi atimti "held" sumas iš ticketų, aktyvių game ir pan.
function available(userId) {
  return Number(balance.get(userId) || 0);
}

module.exports = { available };
