// Single source of truth for voice roster across all engines
const VOICE_ROSTER = [
  {
    id: 'kwame-deep',
    name: 'Kwame — Deep West African Baritone',
    badge: 'KW',
    color: '#8b5cf6',
    accent: 'West African (Ghana)',
    gender: 'male',
    edgeVoice: 'en-GH-KwameNeural',
    rtxVoice: 'kwame-deep'
  },
  {
    id: 'ama-warm',
    name: 'Ama — Warm West African Narrator',
    badge: 'AM',
    color: '#06b6d4',
    accent: 'West African (Ghana)',
    gender: 'female',
    edgeVoice: 'en-GH-AmaNeural',
    rtxVoice: 'ama-warm'
  },
  {
    id: 'marcus-us',
    name: 'Marcus — Crisp American Studio',
    badge: 'MC',
    color: '#10b981',
    accent: 'American (US)',
    gender: 'male',
    edgeVoice: 'en-US-AndrewNeural',
    rtxVoice: 'marcus-us'
  },
  {
    id: 'claire-uk',
    name: 'Claire — Refined British Editorial',
    badge: 'CL',
    color: '#f59e0b',
    accent: 'British (UK)',
    gender: 'female',
    edgeVoice: 'en-GB-SoniaNeural',
    rtxVoice: 'claire-uk'
  },
  {
    id: 'efua-story',
    name: 'Efua — Expressive African Storyteller',
    badge: 'EF',
    color: '#ec4899',
    accent: 'West African (Ghana)',
    gender: 'female',
    edgeVoice: 'en-NG-EzinneNeural',
    rtxVoice: 'efua-story'
  },
  {
    id: 'kofi-bold',
    name: 'Kofi — Bold West African Announcer',
    badge: 'KF',
    color: '#3b82f6',
    accent: 'West African (Nigeria/GH)',
    gender: 'male',
    edgeVoice: 'en-NG-AbeoNeural',
    rtxVoice: 'kofi-bold'
  }
];

function getVoiceById(id) {
  return VOICE_ROSTER.find((v) => v.id === id) || VOICE_ROSTER[0];
}

module.exports = {
  VOICE_ROSTER,
  getVoiceById
};
