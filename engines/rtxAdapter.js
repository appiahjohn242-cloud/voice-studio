// Stage 2 Adapter: Connects to self-hosted Chatterbox, Fish Speech, or Kokoro GPU server
// Compatible with standard OpenAI /v1/audio/speech endpoints
const { getVoiceById } = require('./voices');

async function synthesize({ text, voiceId, speed = 1.0, customVoiceRefUrl = null }) {
  const endpoint = process.env.RTX_TTS_ENDPOINT;
  if (!endpoint) {
    throw new Error('RTX_TTS_ENDPOINT is not configured. Set it in environment variables to use the GPU cluster.');
  }

  const voiceMeta = getVoiceById(voiceId);
  const apiKey = process.env.RTX_TTS_API_KEY || 'local-studio-key';

  const payload = {
    model: process.env.RTX_TTS_MODEL || 'chatterbox',
    input: text,
    voice: voiceMeta.rtxVoice,
    speed: Number(speed) || 1.0,
    response_format: 'mp3'
  };

  // Optional zero-shot voice cloning reference audio URL (for Voice Lab clones)
  if (customVoiceRefUrl) {
    payload.reference_audio = customVoiceRefUrl;
  }

  const res = await fetch(`${endpoint.replace(/\/$/, '')}/v1/audio/speech`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`RTX GPU Engine error (${res.status}): ${errText}`);
  }

  const arrayBuf = await res.arrayBuffer();
  return Buffer.from(arrayBuf);
}

module.exports = {
  name: 'rtx-open-weights-stage2',
  synthesize
};
