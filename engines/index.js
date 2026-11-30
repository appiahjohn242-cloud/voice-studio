const edgeAdapter = require('./edgeAdapter');
const rtxAdapter = require('./rtxAdapter');
const { VOICE_ROSTER, getVoiceById } = require('./voices');

const ADAPTERS = {
  edge: edgeAdapter,
  rtx: rtxAdapter
};

function getActiveEngine() {
  const selected = (process.env.TTS_ENGINE || 'edge').toLowerCase().trim();
  return ADAPTERS[selected] || edgeAdapter;
}

module.exports = {
  getActiveEngine,
  VOICE_ROSTER,
  getVoiceById
};
