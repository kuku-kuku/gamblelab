const fs = require("fs");
const path = require("path");

const DATA_FILE = path.join(__dirname, "balances.json");
const DEFAULT_BALANCE = 1000;

// Load from file on startup
let balances = new Map();

function load() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
      balances = new Map(Object.entries(data));
      console.log(`💾 Loaded ${balances.size} balances`);
    }
  } catch (e) {
    console.error("Failed to load balances:", e);
  }
}

function save() {
  try {
    const data = Object.fromEntries(balances);
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error("Failed to save balances:", e);
  }
}

// Load on module init
load();

function get(id) {
  if (!balances.has(id)) {
    balances.set(id, DEFAULT_BALANCE);
    save();
  }
  return balances.get(id);
}

function set(id, amount) {
  balances.set(id, Math.max(0, Math.floor(amount)));
  save();
}

function add(id, amount) {
  set(id, get(id) + amount);
}

function subtract(id, amount) {
  set(id, get(id) - amount);
}

// Format number with k/m/b suffix
function format(num) {
  if (num >= 1_000_000_000) {
    const val = num / 1_000_000_000;
    return val % 1 === 0 ? `${val}b` : `${val.toFixed(2)}b`;
  }
  if (num >= 1_000_000) {
    const val = num / 1_000_000;
    return val % 1 === 0 ? `${val}m` : `${val.toFixed(2)}m`;
  }
  if (num >= 1_000) {
    const val = num / 1_000;
    return val % 1 === 0 ? `${val}k` : `${val.toFixed(2)}k`;
  }
  return num.toString();
}

// Parse shorthand input (1k, 5m, 2.5b, etc)
function parse(input) {
  if (typeof input === "number") return Math.floor(input);
  
  const str = String(input).toLowerCase().trim();
  const match = str.match(/^([\d.]+)\s*([kmb])?$/);
  
  if (!match) return NaN;
  
  let num = parseFloat(match[1]);
  const suffix = match[2];
  
  if (suffix === "k") num *= 1_000;
  else if (suffix === "m") num *= 1_000_000;
  else if (suffix === "b") num *= 1_000_000_000;
  
  return Math.floor(num);
}

module.exports = { get, set, add, subtract, format, parse, DEFAULT_BALANCE };