const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getActiveEngine, VOICE_ROSTER, getVoiceById } = require('./engines');

const app = express();
const PORT = process.env.PORT || 3000;

const PUBLIC_DIR = path.join(__dirname, 'public');
const AUDIO_DIR = path.join(PUBLIC_DIR, 'audio');
fs.mkdirSync(AUDIO_DIR, { recursive: true });

app.use(express.json({ limit: '2mb' }));
app.use(express.static(PUBLIC_DIR));

// Stage 1 in-memory ledger (ready to swap for Supabase / Cloudflare D1 in Phase 4)
const state = {
  credits: 5000,
  rerollsByScriptHash: new Map(),
  maxFreeRerolls: 2
};

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function formatRate(speedNum) {
  const pct = Math.round((clamp(Number(speedNum) || 1.0, 0.75, 1.5) - 1) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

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
    speed,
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

function normalizeBlocks(payload) {
  if (Array.isArray(payload.blocks) && payload.blocks.length > 0) {
    return payload.blocks
      .map((b) => ({
        voice: getVoiceById(b.voice).id,
        text: String(b.text || '').trim(),
        customVoiceRefUrl: b.customVoiceRefUrl || null
      }))
      .filter((b) => b.text.length > 0);
  }

  const fallbackText = String(payload.text || '').trim();
  if (!fallbackText) return [];

  return [{
    voice: getVoiceById(payload.voice).id,
    text: fallbackText,
    customVoiceRefUrl: null
  }];
}

app.get('/api/health', (req, res) => {
  const engine = getActiveEngine();
  res.json({
    status: 'ok',
    engine: engine.name,
    credits: state.credits,
    voiceCount: VOICE_ROSTER.length
  });
});

app.get('/api/voices', (req, res) => {
  res.json({
    voices: VOICE_ROSTER.map(({ id, name, badge, color, accent, gender }) => ({
      id,
      name,
      badge,
      color,
      accent,
      gender
    }))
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

    const engine = getActiveEngine();
    const audioChunks = [];

    for (const block of blocks) {
      const segments = parseScriptSegments(block.text, speed, pitch);
      for (const seg of segments) {
        if (seg.type === 'pause') {
          audioChunks.push(generateSilenceMp3Buffer(seg.durationSec));
        } else if (seg.type === 'speech' && seg.text) {
          const speechBuf = await engine.synthesize({
            text: seg.text,
            voiceId: block.voice,
            speed: seg.speed,
            rate: seg.rate,
            pitch: seg.pitch,
            tempDir: AUDIO_DIR,
            customVoiceRefUrl: block.customVoiceRefUrl
          });
          audioChunks.push(speechBuf);
        }
      }
    }

    if (!audioChunks.length) {
      return res.status(400).json({ error: 'No spoken audio could be synthesized from the script.' });
    }

    const masterBuffer = Buffer.concat(audioChunks);
    const fileName = `studio_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.mp3`;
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
      engine: engine.name,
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
  console.log(`Voice Studio server running on port ${PORT} [engine: ${getActiveEngine().name}]`);
});
