const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getActiveEngine, VOICE_ROSTER, getVoiceById } = require('./engines');
const { generateScript } = require('./routes/script');
const { isolateAudio } = require('./routes/isolate');


function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\const app = express();");
}

function applyPronunciations(text, rules) {
  let out = String(text || "");
  if (!Array.isArray(rules) || !rules.length) return out;
  for (const rule of rules) {
    const term = String(rule?.term || "").trim();
    const spoken = String(rule?.spoken || "").trim();
    if (!term || !spoken) continue;
    const regex = new RegExp(`\\b${escapeRegExp(term)}\\b`, "gi");
    out = out.replace(regex, spoken);
  }
  return out;
}

function formatSrtTimestamp(totalSeconds) {
  const safeSec = Math.max(0, Number(totalSeconds) || 0);
  const hours = Math.floor(safeSec / 3600);
  const minutes = Math.floor((safeSec % 3600) / 60);
  const seconds = Math.floor(safeSec % 60);
  const millis = Math.round((safeSec - Math.floor(safeSec)) * 1000);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

function buildSrtSubtitles(blocksInput, speed = 1.0) {
  const pace = Math.max(0.5, Number(speed) || 1.0);
  const lines = Array.isArray(blocksInput) && blocksInput.length
    ? blocksInput.map((b) => String(b?.text || "").trim()).filter(Boolean)
    : [];

  if (!lines.length) return "";

  let cursor = 0;
  return lines.map((rawLine, idx) => {
    const cleanCaption = rawLine
      .replace(/\[(excited|whisper|serious|pause\s*[0-9.]+s?)\]/gi, "")
      .replace(/\s+/g, " ")
      .trim() || rawLine;

    const wordCount = Math.max(1, cleanCaption.split(/\s+/).length);
    const estimatedSec = Math.max(1.4, (wordCount / 2.4) / pace);
    const startSec = cursor;
    const endSec = startSec + estimatedSec;
    cursor = endSec + 0.25;

    return `${idx + 1}\n${formatSrtTimestamp(startSec)} --> ${formatSrtTimestamp(endSec)}\n${cleanCaption}`;
  }).join("\n\n") + "\n";
}

const app = express();
const PORT = process.env.PORT || 3000;

const PUBLIC_DIR = path.join(__dirname, 'public');
const AUDIO_DIR = path.join(PUBLIC_DIR, 'audio');
const UPLOADS_DIR = path.join(PUBLIC_DIR, 'uploads');
fs.mkdirSync(AUDIO_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

app.use(express.json({ limit: '35mb' }));
app.use(express.static(PUBLIC_DIR));

const state = {
  credits: 5000,
  rerollsByScriptHash: new Map(),
  maxFreeRerolls: 2,
  clonedVoices: []
};

function getAllVoices() {
  return [...VOICE_ROSTER, ...state.clonedVoices];
}

function findVoice(id) {
  return getAllVoices().find((v) => v.id === id) || VOICE_ROSTER[0];
}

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
      .map((b) => {
        const matched = findVoice(b.voice);
        return {
          voice: matched.id,
          engineVoiceId: matched.isCloned ? matched.id : (matched.baseVoiceId || matched.id),
          customVoiceRefUrl: matched.sampleUrl || b.customVoiceRefUrl || null,
          text: String(b.text || '').trim()
        };
      })
      .filter((b) => b.text.length > 0);
  }

  const fallbackText = String(payload.text || '').trim();
  if (!fallbackText) return [];

  const matched = findVoice(payload.voice);
  return [{
    voice: matched.id,
    engineVoiceId: matched.isCloned ? matched.id : (matched.baseVoiceId || matched.id),
    customVoiceRefUrl: matched.sampleUrl || null,
    text: fallbackText
  }];
}

app.get('/api/health', (req, res) => {
  const engine = getActiveEngine();
  res.json({
    status: 'ok',
    engine: engine.name,
    credits: state.credits,
    voiceCount: getAllVoices().length,
    clonedCount: state.clonedVoices.length
  });
});

app.get('/api/voices', (req, res) => {
  const voices = getAllVoices().map(({ id, name, badge, color, accent, gender, isCloned, sampleUrl }) => ({
    id,
    name,
    badge,
    color,
    accent,
    gender,
    isCloned: Boolean(isCloned),
    sampleUrl: sampleUrl || null
  }));
  res.json({ voices });
});


app.post('/api/audio/isolate', async (req, res) => {
  try {
    const { audioBase64, fileName, mode } = req.body || {};
    const result = await isolateAudio({
      audioBase64,
      fileName,
      mode,
      uploadsDir: UPLOADS_DIR
    });
    return res.json(result);
  } catch (err) {
    console.error('[/api/audio/isolate Error]:', err);
    return res.status(400).json({ error: err.message || 'Failed to isolate vocals.' });
  }
});

app.post('/api/script/generate', async (req, res) => {
  try {
    const { prompt, format, tone, lines, speakerMode, voiceIds } = req.body || {};
    const blocks = await generateScript({ prompt, format, tone, lines, speakerMode, voiceIds });
    res.json({ blocks });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not generate script.' });
  }
});

app.post('/api/voices/clone', async (req, res) => {
  try {
    const {
      name,
      accent = 'West African (Ghana)',
      baseVoiceId = 'kwame-deep',
      consentConfirmed = false,
      fileName = 'sample.mp3',
      audioBase64 = ''
    } = req.body || {};

    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return res.status(400).json({ error: 'Please enter a name for your voice clone.' });
    }
    if (!consentConfirmed) {
      return res.status(400).json({ error: 'Written/explicit rights & consent confirmation is required.' });
    }
    if (!audioBase64 || typeof audioBase64 !== 'string') {
      return res.status(400).json({ error: 'Please choose a reference audio file (MP3/WAV) before registering a cloned voice.' });
    }

    const base64Data = audioBase64.includes(',') ? audioBase64.split(',')[1] : audioBase64;
    const buf = Buffer.from(base64Data, 'base64');
    if (buf.length === 0) {
      return res.status(400).json({ error: 'Uploaded audio file is empty.' });
    }
    if (buf.length > 10 * 1024 * 1024) {
      return res.status(413).json({ error: 'Audio sample exceeds 10 MB limit.' });
    }

    const baseVoice = getVoiceById(baseVoiceId);
    const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'voice';
    const id = `clone-${slug}-${crypto.randomBytes(2).toString('hex')}`;
    const badge = cleanName.slice(0, 2).toUpperCase();
    const ext = path.extname(String(fileName || 'sample.mp3')).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.mp3';
    const storedFile = `${id}${ext}`;
    await fs.promises.writeFile(path.join(UPLOADS_DIR, storedFile), buf);
    const sampleUrl = `/uploads/${storedFile}`;

    const newVoice = {
      id,
      name: `${cleanName} — ${accent}`,
      badge,
      color: '#a855f7',
      accent,
      gender: baseVoice.gender || 'custom',
      edgeVoice: baseVoice.edgeVoice,
      rtxVoice: baseVoice.rtxVoice,
      baseVoiceId: baseVoice.id,
      sampleUrl,
      isCloned: true,
      consentConfirmed: true,
      createdAt: new Date().toISOString()
    };

    state.clonedVoices.push(newVoice);

    res.status(201).json({
      voice: {
        id: newVoice.id,
        name: newVoice.name,
        badge: newVoice.badge,
        color: newVoice.color,
        accent: newVoice.accent,
        gender: newVoice.gender,
        isCloned: true,
        sampleUrl: newVoice.sampleUrl
      },
      message: `Cloned voice "${cleanName}" registered with uploaded sample.`
    });
  } catch (err) {
    console.error('Error in /api/voices/clone:', err);
    res.status(500).json({ error: 'Failed to register cloned voice sample.' });
  }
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
            voiceId: block.engineVoiceId,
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


app.get("/api/auth/google/status", (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID || "";
  const redirectUri = process.env.GOOGLE_REDIRECT_URI || "";
  if (!clientId || !redirectUri) {
    return res.json({ configured: false });
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    access_type: "offline",
    prompt: "consent"
  });
  return res.json({
    configured: true,
    authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
  });
});

app.listen(PORT, () => {
  console.log(`Voice Studio server running on port ${PORT} [engine: ${getActiveEngine().name}]`);
});
