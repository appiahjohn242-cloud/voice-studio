const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EdgeTTS } = require('node-edge-tts');
const { getVoiceById } = require('./voices');

async function runSingleAttempt(text, edgeVoice, rate, pitch, outPath) {
  const options = {
    voice: edgeVoice,
    lang: edgeVoice.startsWith('en-GB') ? 'en-GB' : 'en-US',
    outputFormat: 'audio-24khz-48kbitrate-mono-mp3'
  };
  if (rate && rate !== '+0%') options.rate = rate;
  if (pitch && pitch !== '+0%') options.pitch = pitch;

  const tts = new EdgeTTS(options);
  await tts.ttsPromise(text, outPath);
}

async function synthesize({ text, voiceId, rate, pitch, tempDir }) {
  const voiceMeta = getVoiceById(voiceId);
  const tempPath = path.join(tempDir, `edge_${crypto.randomBytes(6).toString('hex')}.mp3`);

  const attempts = [
    { voice: voiceMeta.edgeVoice, rate, pitch },
    { voice: voiceMeta.edgeVoice, rate: '+0%', pitch: '+0%' },
    { voice: 'en-US-AndrewNeural', rate: '+0%', pitch: '+0%' }
  ];

  let lastErr;
  for (const attempt of attempts) {
    try {
      await runSingleAttempt(text, attempt.voice, attempt.rate, attempt.pitch, tempPath);
      const buf = await fs.promises.readFile(tempPath);
      await fs.promises.unlink(tempPath).catch(() => {});
      if (buf.length > 0) return buf;
    } catch (err) {
      lastErr = err;
      await fs.promises.unlink(tempPath).catch(() => {});
    }
  }

  throw lastErr || new Error('EdgeTTS synthesis failed across all fallback attempts');
}

module.exports = {
  name: 'edge-neural-stage1',
  synthesize
};
