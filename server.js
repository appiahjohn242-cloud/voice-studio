const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EdgeTTS } = require('node-edge-tts');

const app = express();
const PORT = process.env.PORT || 3000;

const PUBLIC_DIR = path.join(__dirname, 'public');
const AUDIO_DIR = path.join(PUBLIC_DIR, 'audio');
fs.mkdirSync(AUDIO_DIR, { recursive: true });

app.use(express.json({ limit: '1mb' }));
app.use(express.static(PUBLIC_DIR));

const state = {
  credits: 5000,
  rerollsByScriptHash: new Map(),
  maxFreeRerolls: 2
};

const VOICE_MAP = {
  'kwame-deep': 'en-GH-KwameNeural',
  'ama-warm': 'en-GH-AmaNeural',
  'marcus-us': 'en-US-AndrewNeural',
  'claire-uk': 'en-GB-SoniaNeural'
};

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function formatRate(speedNum) {
  const pct = Math.round((clamp(Number(speedNum) || 1.0, 0.75, 1.5) - 1) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

// Edge TTS / node-edge-tts expects percentage or st/hz format; percentage is widely accepted
function formatPitch(pitchNum) {
  const pct = Math.round(clamp(Number(pitchNum) || 0, -10, 10) * 2);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

function parseScriptSegments(rawText, baseSpeed, basePitch) {
  const pauseRegex = /\[pause\s+(\d+(?:\.\d+)?)s?\]/gi;
  const segments = [];
  let lastIndex = 0;
  let match;

  while ((match = pauseRegex.exec(rawText)) !== null) {
    const beforeText = rawText.slice(lastIndex, match.index).trim();
    if (beforeText) {
      segments.push(buildSpeechSegment(beforeText, baseSpeed, basePitch));
    }
    const seconds = clamp(parseFloat(match[1]) || 0, 0.1, 5.0);
    segments.push({ type: 'pause', durationSec: seconds });
    lastIndex = pauseRegex.lastIndex;
  }

  const tailText = rawText.slice(lastIndex).trim();
  if (tailText) {
    segments.push(buildSpeechSegment(tailText, baseSpeed, basePitch));
  }

  return segments;
}

function buildSpeechSegment(text, baseSpeed, basePitch) {
  let speed = clamp(Number(baseSpeed) || 1.0, 0.75, 1.5);
  let pitch = clamp(Number(basePitch) || 0, -10, 10);

  if (/\[excited\]/i.test(text)) {
    speed = clamp(speed * 1.12, 0.75, 1.5);
    pitch = clamp(pitch + 3, -10, 10);
  } else if (/\[whisper\]/i.test(text)) {
    speed = clamp(speed * 0.9, 0.75, 1.5);
    pitch = clamp(pitch - 3, -10, 10);
  } else if (/\[serious\]/i.test(text)) {
    speed = clamp(speed * 0.94, 0.75, 1.5);
    pitch = clamp(pitch - 2, -10, 10);
  }

  const cleanText = text
    .replace(/\[(excited|whisper|serious)\]/gi, '')
    .replace(/[^\p{L}\p{N}\p{P}\p{Zs}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    type: 'speech',
    text: cleanText,
    rate: formatRate(speed),
    pitch: formatPitch(pitch)
  };
}

function generateSilenceMp3Buffer(durationSec) {
  const frameDurationSec = 417 / (128000 / 8);
  const frameCount = Math.max(1, Math.round(durationSec / frameDurationSec));
  const frameSize = 417;
  const totalBuf = Buffer.alloc(frameCount * frameSize);
  const header = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
  for (let i = 0; i < frameCount; i++) {
    header.copy(totalBuf, i * frameSize);
  }
  return totalBuf;
}

async function runSingleTtsAttempt(text, voice, rate, pitch, outPath) {
  const options = {
    voice,
    lang: voice.startsWith('en-GB') ? 'en-GB' : 'en-US',
    outputFormat: 'audio-24khz-48kbitrate-mono-mp3'
  };
  if (rate && rate !== '+0%') options.rate = rate;
  if (pitch && pitch !== '+0%') options.pitch = pitch;

  const tts = new EdgeTTS(options);
  await tts.ttsPromise(text, outPath);
}

async function synthesizeSpeechToBuffer(text, voiceKey, rate, pitch) {
  const primaryVoice = VOICE_MAP[voiceKey] || VOICE_MAP['kwame-deep'];
  const tempName = `seg_${crypto.randomBytes(6).toString('hex')}.mp3`;
  const tempPath = path.join(AUDIO_DIR, tempName);

  const attempts = [
    { voice: primaryVoice, rate, pitch },
    { voice: primaryVoice, rate: '+0%', pitch: '+0%' },
    { voice: 'en-US-AndrewNeural', rate: '+0%', pitch: '+0%' }
  ];

  let lastErr;
  for (const attempt of attempts) {
    try {
      await runSingleTtsAttempt(text, attempt.voice, attempt.rate, attempt.pitch, tempPath);
      const buf = await fs.promises.readFile(tempPath);
      await fs.promises.unlink(tempPath).catch(() => {});
      if (buf.length > 0) return buf;
    } catch (err) {
      lastErr = err;
      await fs.promises.unlink(tempPath).catch(() => {});
    }
  }

  throw lastErr || new Error('All TTS attempts failed');
}

function normalizeBlocks(payload) {
  if (Array.isArray(payload.blocks) && payload.blocks.length > 0) {
    return payload.blocks
      .map((b) => ({
        voice: VOICE_MAP[b.voice] ? b.voice : 'kwame-deep',
        text: String(b.text || '').trim()
      }))
      .filter((b) => b.text.length > 0);
  }

  const fallbackText = String(payload.text || '').trim();
  if (!fallbackText) return [];

  const fallbackVoice = VOICE_MAP[payload.voice] ? payload.voice : 'kwame-deep';
  return [{ voice: fallbackVoice, text: fallbackText }];
}

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'NovaVoice AI Studio',
    credits: state.credits,
    voices: Object.keys(VOICE_MAP)
  });
});

app.post('/api/generate', async (req, res) => {
  try {
    const blocks = normalizeBlocks(req.body || {});
    if (!blocks.length) {
      return res.status(400).json({ error: 'Please provide dialogue text before generating audio.' });
    }

    const speed = clamp(Number(req.body.speed) || 1.0, 0.75, 1.5);
    const pitch = clamp(Number(req.body.pitch) || 0, -10, 10);

    const scriptSignature = JSON.stringify({ blocks, speed, pitch });
    const scriptHash = crypto.createHash('sha256').update(scriptSignature).digest('hex');

    const totalChars = blocks.reduce((sum, b) => sum + b.text.length, 0);
    const rerollsUsed = state.rerollsByScriptHash.get(scriptHash) || 0;
    const isFreeReroll = rerollsUsed < state.maxFreeRerolls;
    const creditCost = isFreeReroll ? 0 : totalChars;

    if (state.credits < creditCost) {
      return res.status(402).json({
        error: `Insufficient rollover credits. Need ${creditCost}, have ${state.credits}.`,
        credits: state.credits
      });
    }

    const audioChunks = [];
    for (const block of blocks) {
      const segments = parseScriptSegments(block.text, speed, pitch);
      for (const seg of segments) {
        if (seg.type === 'pause') {
          audioChunks.push(generateSilenceMp3Buffer(seg.durationSec));
        } else if (seg.type === 'speech' && seg.text) {
          const speechBuf = await synthesizeSpeechToBuffer(seg.text, block.voice, seg.rate, seg.pitch);
          audioChunks.push(speechBuf);
        }
      }
    }

    if (!audioChunks.length) {
      return res.status(400).json({ error: 'No spoken audio could be synthesized from the script.' });
    }

    const masterBuffer = Buffer.concat(audioChunks);
    const fileName = `novavoice_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.mp3`;
    const filePath = path.join(AUDIO_DIR, fileName);
    await fs.promises.writeFile(filePath, masterBuffer);

    if (isFreeReroll) {
      state.rerollsByScriptHash.set(scriptHash, rerollsUsed + 1);
    } else {
      state.credits -= creditCost;
    }

    const updatedRerollsUsed = state.rerollsByScriptHash.get(scriptHash) || 0;
    const freeRerollsLeft = Math.max(0, state.maxFreeRerolls - updatedRerollsUsed);

    res.json({
      audioUrl: `/audio/${fileName}`,
      credits: state.credits,
      freeRerollsLeft,
      creditCost,
      wasFreeReroll: isFreeReroll,
      message: isFreeReroll
        ? `Rendered with free re-roll (${freeRerollsLeft} left on this exact script).`
        : `Rendered (${creditCost.toLocaleString()} rollover credits deducted).`
    });
  } catch (err) {
    console.error('Error in /api/generate:', err);
    res.status(500).json({ error: 'Failed to synthesize multi-speaker audio.' });
  }
});

app.listen(PORT, () => {
  console.log(`NovaVoice AI Studio server running on port ${PORT}`);
});
